import Foundation
import FoundationModels

private struct Request: Decodable {
    struct Agent: Decodable {
        let name: String
        let instructions: String
    }

    struct Message: Codable {
        let role: String
        let content: String
    }

    let input: String
    let agent: Agent
    let history: [Message]
}

private struct Response: Encodable {
    var text: String? = nil
    var error: String? = nil
    var transcriptTokens: Int? = nil
}

@main
struct PrivateChat {
    static func main() async {
        let model = SystemLanguageModel.default
        switch CommandLine.arguments.dropFirst().first {
        case "availability":
            print(model.isAvailable ? "available" : "unavailable")
        case "respond":
            let response = await respond(model)
            if let output = try? JSONEncoder().encode(response) {
                FileHandle.standardOutput.write(output)
            }
        default:
            break
        }
    }

    private static func respond(_ model: SystemLanguageModel) async -> Response {
        guard model.isAvailable else { return Response(error: "unavailable") }
        do {
            let data = try FileHandle.standardInput.readToEnd() ?? Data()
            let request = try JSONDecoder().decode(Request.self, from: data)

            do {
                return try await generate(request, model: model, includeHistory: true)
            } catch LanguageModelSession.GenerationError.exceededContextWindowSize
                where !request.history.isEmpty {
                return try await generate(request, model: model, includeHistory: false)
            }
        } catch LanguageModelSession.GenerationError.exceededContextWindowSize {
            return Response(error: "context")
        } catch LanguageModelSession.GenerationError.guardrailViolation,
            LanguageModelSession.GenerationError.refusal {
            return Response(error: "declined")
        } catch LanguageModelSession.GenerationError.assetsUnavailable {
            return Response(error: "unavailable")
        } catch {
            return Response(error: "failed")
        }
    }

    private static func generate(_ request: Request, model: SystemLanguageModel, includeHistory: Bool) async throws -> Response {
        let session = LanguageModelSession(
            model: model,
            instructions: """
                You are a private chat assistant in CloudHand. Answer directly and concisely.
                Prior messages, when provided, are conversation context. Answer the current message.
                Your name is \(request.agent.name).
                \(request.agent.instructions)
                """
        )
        var prompt = request.input
        if includeHistory && !request.history.isEmpty {
            let history = try JSONEncoder().encode(request.history)
            prompt = "Prior messages (JSON):\n\(String(decoding: history, as: UTF8.self))\n\nCurrent message:\n\(request.input)"
        }
        let response = try await session.respond(
            to: prompt,
            options: GenerationOptions(maximumResponseTokens: 650)
        )
        var count: Int?
        if #available(macOS 26.4, *) {
            count = try? await model.tokenCount(for: session.transcript)
        }
        return Response(text: response.content, transcriptTokens: count)
    }
}
