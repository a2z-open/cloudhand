# CloudHand

**Give your AI a computer that stays on.** CloudHand gives you agent chat in the browser, a Linux desktop and terminal on Akamai, and a connection to your real Mac. Start a job, close the tab, and pick it up on another device. If the result belongs on your Mac, CloudHand can save it to the folder you chose when the Mac reconnects.

## What you can ask CloudHand today

- **“Compare 30 open-source AI agent repositories. Build and test an interactive prototype, then save the report to my Mac.”** Get a source-linked recommendation and a standalone HTML prototype you can open offline.
- **“Open Apple Notes on my Mac and create a note called Project ideas.”** Approve the action in chat. CloudHand uses the real Mac’s mouse and keyboard and checks the note title before returning a receipt.
- **“Make me a small interactive website.”** Publish a complete HTML reply to a password-protected preview link you can open in another browser.
- **“Build the CloudHand web app on Akamai.”** Approve the build and leave. Return from another device to inspect the output and open the cloud desktop or terminal.
- **“Use my installed Codex skill for this.”** Select the skill in the Mac workspace and run the task through your signed-in Codex CLI. For a private text draft on a supported Mac, choose **Apple on-device** and open the result in TextEdit.

We ran the 30-repository task on Akamai, closed Chrome, and stopped the Mac connector. Akamai finished and queued the report. When the connector came back, the report appeared in Finder and matched the cloud copy byte for byte. Native app actions use an awake, connected Mac with the relevant permission. [Recorded demo and test results](docs/demo.md#recorded-acceptance-on-november-20-2026) · [Closed-lid testing status](docs/power.md)

## What we’re building toward

Imagine dropping a whole afternoon’s work into one chat. These are the workflows we want CloudHand to take on next.

- **“Read this project note on my Mac. Let me approve a short brief, then use that brief to research competitors on Akamai and drop the report in Finder.”** Review the exact text before it leaves your Mac and see what Akamai received.
- **“Turn this sketch into a landing page. Build it, check it at phone size, and give me a link I can share.”** Follow the run from a rough idea to a tested preview.
- **“Use my release skill to run the build and tests overnight. Save the logs to my Mac and ask me before publishing.”** Come back to the output, the test results, and a decision you can make in the same conversation.

[Live demo walkthrough](docs/demo.md) · [Architecture and roadmap](docs/architecture.md) · [Open-source evaluation](docs/open-source.md) · [Closed-lid support](docs/power.md) · [Laptop connector](connector/README.md)

## Open the demo

Open [CloudHand on Akamai](https://cloudhand-live.66-175-217-106.sslip.io/). On the owner's Mac, double-click [the sign-in helper](scripts/CloudHand-Login.command) in Finder, choose Cloud workspace and paste the copied password for `operator`. Choose Cloud desktop or Cloud terminal in the same helper to use their separate password. The app, terminal, and preview each ask for a login when first opened.

- To deploy a page, ask the agent to make a small interactive website. Click **Publish page** on a complete HTML reply and open the result. Each published page has its own password-protected URL. For a project you build yourself, publish its static output from the terminal using `cloudhand-publish ./dist`. [Project publishing](deploy/preview.md)
- To demonstrate a persistent job, ask **Build the CloudHand web app** in the Akamai workspace, approve **Run Build web app**, and close the tab. Return to **Akamai computer → Runs → Open conversation** to see the build output.
- Open **Akamai computer → Open desktop controls** to use Linux apps directly. Closing the tab leaves the applications running. Under **Terminal and remote access**, **Open terminal** gives you a persistent shell on the same Nanode. [Cloud desktop](deploy/desktop.md) · [Terminal](deploy/terminal.md)
- To operate your paired physical computer from the hosted chat, enable desktop actions during pairing, ask **Open Calculator on my laptop**, select the laptop, then press **Confirm action**. The same flow can open its text editor or center its pointer.
- To create an Apple note, enable the separate **Apple Notes** permission during Mac pairing. Ask **Open Notes and create a new note called this is agi on my Mac**. Check the title and computer on the action card and select **Confirm action**. The connector moves the Mac pointer to New Note, types the title, and checks the editor before returning a receipt. In the Mac workspace, **Watch this Mac** lets you choose a window to follow locally.
- To ask about a screenshot, select an Akamai model and paste the image into the composer. Check the thumbnail, add a question, and send. CloudHand sends that image to the selected model. You can remove it before sending.
- On the Mac, open [the Mac workspace](http://127.0.0.1:4317/) or double-click [the Mac workspace launcher](scripts/Open-Mac-Workspace.command). Under **Model**, choose **Apple on-device**, request a draft and choose **Open in TextEdit** from the reply menu. The text stays on the Mac. **This Mac → Workspace tools** also offers native app launches, Xcode sample opening, and a Swift compiler check when available.
- In an Akamai chat, choose **Qwen3.8-27B** or **Gemma 4 26B A4B**, then **Quick reply** or **Think first**. Open **Tokens** for chat and workspace totals and the input/output breakdown. Older replies without provider counts are marked. Apple on-device shows its transcript count separately on supported Macs.
- For a task that uses an installed skill on your Mac, choose **Model → Codex on this Mac**. Open **+ → Plugins and skills** or type `/skills`, select a skill, and send the task. CloudHand uses your signed-in Codex CLI with the selected skill's installed files. If the task starts in the judge demo, **Open Mac workspace** takes you to the local composer.
- To use the computer from chat, ask **Open Downloads in Finder** on the Mac, or try **Open Calculator** and **Move cursor to center** on the Nanode. On Akamai, click **Watch desktop** to see the screen. Choose **Confirm action** to run the displayed action. Under **Plugins and skills → Actions**, the Mac also offers actions through its signed-in Codex connections.

## Run from source

Use Node.js 24, npm, and Python 3.10 or newer. For development, run `npm ci` followed by `npm run dev` and visit `http://127.0.0.1:5173/`. For a production build, run `npm run build` followed by `npm start`, then visit `http://127.0.0.1:4317/`. Run `npm test` for the automated checks.

On a Mac with CloudHand already running, `scripts/Open-Mac-Workspace.command --refresh` rebuilds and restarts the installed local workspace. Sign in to the Codex CLI on the Mac to use **Codex on this Mac**.

To enable hosted chat, set `AKAMAI_INFERENCE_API_KEY` on the server, or supply it in an owner-only file at `~/.config/cloudhand/inference.env`. The public site uses Akamai Serverless Inference for chat and embeddings, Linode for compute and durable storage, and a Cloud Firewall for incoming traffic. The local Private AI option requires an available Apple Foundation Models runtime. [Linode installation and HTTPS setup](deploy/README.md)

## Where work runs

The computer named in the header runs your jobs and saves the results of Akamai chats. The model picker chooses where the AI processes the prompt. Selecting an Akamai model in the Mac workspace still runs tools on the Mac. For work that should continue while the Mac sleeps, open the Akamai workspace and give the cloud computer the files it needs. Use **+ → Send text files to Akamai** to include up to four text files totaling 8 KB in a message.

Search by meaning sends the search term and recent Akamai prompts to Akamai's embedding model. Apple on-device processes text on the Mac and keeps the conversation history in the current browser. Browser-only file previews stay in that browser.

Codex processes prompts and task context through your account. Its tools execute on the Mac using workspace-write permissions. The launcher's default folder for Codex-created files is `~/.config/cloudhand/mac-runs/codex-workspace`. The reply reports the paths of files it created. Connected plugin actions are available separately under **Plugins and skills → Actions**.

Use the terminal or desktop yourself, or ask the agent to open a supported app, move the pointer, or click. The hosted chat shows the actions enabled on each paired laptop. The local Mac workspace additionally supports its own named apps and pointer controls. Imported Markdown skills supply agent instructions. Under **Plugins and skills → Actions**, **Open interactive Codex** opens your installed Codex CLI in the Mac browser terminal with its own plugin catalog, permissions, account and usage limits. CloudHand meters its own model calls separately.
