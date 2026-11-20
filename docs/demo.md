# Give the agent a job and close the lid

CloudHand is for someone who wants the result of a computer task but needs to take their laptop somewhere else. The agent can use the cloud computer throughout the trip. A step that needs the person's actual computer has its own destination, permission and status.

## Try the live demo

1. Open [CloudHand on Akamai](https://cloudhand-live.66-175-217-106.sslip.io/) with the owner login. In the computer menu choose **Laptops → Pair a laptop**. Download the connector, generate a code and open the setup launcher on the laptop. Pick a new folder. For this demo enable opening a delivered report in the editor. To try the optional native actions, grant desktop actions separately.
2. On your laptop open **Share a text file**. Choose a short, non-sensitive brief with an unmistakable requirement, for example “Use Silver Observatory in the recommendation.” In the website choose **+ → Attach from laptop** and attach that brief. Choose **+ → Result destination**, the laptop and a fresh filename like `agent-research.txt`. Select the editor option if desired.
3. Ask **“Research the best open-source AI agents on GitHub, compare 30 repositories, build a working prototype using a documented architecture, test it, and write a short recommendation using the attached brief.”** Wait for the task to be accepted. Close the browser. Stop the connector or disconnect the laptop to demonstrate the offline case.
4. Return to the website in a fresh browser, or use another device with the owner login. Open **Akamai computer → Laptops**. When the cloud finishes and the connector is away, the report is queued. Open its conversation to see the references and download the comparison app. Search data can change between runs. When a reviewed README documents a supported tool-loop pattern, the download also runs a small implementation of the pattern using the collected data.
5. Reconnect the original laptop and start the connector. The report appears in the folder you chose. Look for the distinctive words and compare two reference links with the actual README or repository page. The website shows **Saved to laptop**. Download the HTML prototype, disconnect its browser from the network, filter the dataset and, if available, press **Run workflow** to inspect the tools and observations.
6. To demonstrate the difference between the two computers, ask **“Open Calculator on my laptop.”** Select the paired computer and press **Confirm action**. An awake, unlocked laptop with the desktop grant can launch its own app. In a new chat, **“Center the pointer on my laptop”** requests a separate approval. The actions and their outcomes also appear under **Laptops**.

Keep the computer connected to power if you plan a physical closed-display demonstration. Verify your hardware and policy before the event. Stopping the connector demonstrates the network-offline behavior without changing laptop settings. [Power guide](power.md)

## What judges can inspect

- The cloud computer is a persistent Linux environment on an Akamai Linode. The terminal, desktop and run history can be reopened from the website. The physical laptop receives only the file or particular action the owner selected.
- The research worker obtains a snapshot of public GitHub data and a few README excerpts. Akamai Inference recommends a repository for the attached brief. The runtime verifies which sources support the choice, renders the report from those records and tests the generated offline artifact. The result distinguishes GitHub popularity, documented architecture and a working implementation of a bounded pattern.
- The original shared file, the model input, the cloud reply, the queued delivery and the local saved file are distinct steps. The compact token view displays the counts actually returned by Akamai.

## Recorded acceptance on November 20, 2026

At 1:42 p.m. Pacific a clean Chrome session submitted the 30-repository task with a real Mac's explicitly shared “Silver Observatory” brief. The browser closed immediately after acceptance and the connector was stopped. Akamai finished the research and queued the report while the destination folder still had no report. Starting the connector delivered a 5,061-byte file matching the cloud reply byte for byte. A fresh browser session reopened the conversation and downloaded its HTML. [Download the recorded run's prototype with the owner login](https://cloudhand-live.66-175-217-106.sslip.io/api/runs/f597348b-25c1-4fb5-95a1-46553eda51d7/prototype)

| Check | Observed result |
| --- | --- |
| Research coverage | 30 repository records, three README excerpts. The report recommended `vercel/ai` and linked to the same reviewed source used by the prototype. |
| Model work | Akamai's Qwen3.8-27B reported 3,998 input and 20 output tokens. The model selected sources in a structured response. The service assembled the report from checked evidence. |
| Offline artifact | With browser networking disabled, the page displayed all 30 records, filtered to zero for a missing term, and ran its two local tools to count repositories and identify the most-starred result. |
| Cloud browser | From hosted chat, **Open web browser on the cloud desktop** showed a confirmation, opened a visible 1,000 × 700 NetSurf window, and displayed the live desktop preview. In a separate check NetSurf loaded the Example Domain HTTPS page. It supports documentation and static sites. Modern JavaScript apps need a different browser. |
| Local delivery | The saved file's SHA-256 was `afd32d2ac4ef9847ff535b9c028e4960b09dc43948f655d5611da64e8068e05a`. The fresh session showed **Saved to laptop**. |
| Physical Mac actions | In a separate hosted browser test at 1:40 p.m., the proposal left the foreground app unchanged and queued no desktop action. After confirmation, macOS reported Calculator in the foreground. A second confirmation moved the actual pointer to (735, 478), exactly at the main display's center. Both test devices were revoked after use. |
| Apple Notes on the paired Mac | The owner approved one note in hosted chat. Open Computer Use clicked New Note and entered `this is agi`. The connector verified the editor text, and an independent read-only check of Apple Notes found one new saved note with that exact title. A follow-up in the same chat returned the completed receipt. |
| Cloud Calculator | A hosted chat asked “Calculate 27 × 14 in Calculator.” After confirmation, Open Computer Use clicked the cloud app's controls. Both the desktop preview and the receipt showed 378. |
| Cloud scratchpad | A single hosted chat created a scratchpad, appended text and replaced its contents. Each confirmed action targeted the same editor, and the worker verified the resulting text in the application. |
| Screenshot paste | In hosted Chrome, both Qwen3.8-27B and Gemma 4 26B A4B identified a purple triangle pasted from the clipboard. The composer also previewed and removed a JPEG selected through the file picker. |

The offline test closed Chrome and stopped the helper on an awake Mac. Physical closed-lid operation and a Windows hardware run still need separate verification. The hosted deployment has one authenticated owner and one cloud workspace.

[Judging rubric and sponsor deck notes](demo-sponsor.md) · [Architecture and implementation boundaries](architecture.md) · [Open-source evaluation](open-source.md)
