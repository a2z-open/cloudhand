# CloudHand architecture

CloudHand gives a person a computer on Akamai that can finish a task after they close their laptop. A researcher can submit a GitHub comparison from the website, reopen the conversation on another device, download the tested prototype, and have the written report delivered to one folder on their own laptop when it comes back online. The website can start a cloud run with no laptop paired. A person who wants a local result pairs a helper and chooses its permissions. [Live demo and acceptance evidence](demo.md) · [Setup](../README.md)

## Feasibility and execution targets

| What the owner asks for | Where the work happens | Availability |
| --- | --- | --- |
| Research repositories, compare them, generate a prototype and keep the report | The Linode fetches public GitHub records, builds and tests a single-file prototype, and asks Akamai Inference to choose a candidate using the owner’s brief and the collected evidence. | The accepted job outlives the tab and the submitting laptop. The Linode, its disk, GitHub and the model service must be available for their respective steps. |
| Save the report to my laptop and open it for me | The paired helper writes a new text file in the approved folder. It can request TextEdit on Mac or Notepad on Windows if the owner enabled that capability and selected it for this report. | The cloud can finish first. Delivery waits for an awake, connected helper running in the signed-in account. |
| Open Calculator or the text editor on my physical laptop, or center its pointer | A separate desktop grant lets the paired helper perform these three named actions. The owner selects the target and confirms each action on the website. | The helper must be reachable, with an active local desktop. Unclaimed approvals expire instead of waiting indefinitely for the next wake. |
| Create a named note on my Mac | After the owner confirms the title in chat, the paired Mac opens Apple Notes, moves the cursor to New Note, clicks, enters the title and checks the editor. A later question about the action reads its receipt. | Requires the Apple Notes pairing grant, macOS Accessibility permission and an awake, unlocked desktop. |
| Ask about a screenshot | The composer previews the pasted image. Sending it passes its pixels and the question to the selected Akamai model. | The browser can resize the image before sending. The cloud worker releases the queued image after the run finishes. |
| Use my notes in the research | On the laptop the owner selects one text file and confirms its upload. In the website they select the shared file as an attachment to a cloud message. | Upload requires the helper to reach the site. Once uploaded, the cloud can work from that copy while the laptop is offline. |
| Operate a cloud computer | The Linux workspace provides a graphical desktop, a lightweight NetSurf web browser, a terminal for the human operator, and a separate preview site. Confirmed computer actions target this Linux session. | Closing the browser disconnects its viewer. The Linux services are independent of the laptop. |
| Work directly on this Mac | The separate loopback Mac workspace can draft in TextEdit, open known apps and perform supported pointer actions with the Mac user's permissions. It offers Apple on-device inference where supported. | The Mac must be awake and running the local workspace. Choosing a hosted model there changes where inference runs. The workspace's tools still operate on the Mac. |

An ordinary website can accept an uploaded file, but continuing to operate native apps after the page closes requires a running process with local OS permissions. The user's folder selection, device grant and local process establish that boundary. Cloud operation alone cannot wake a sleeping computer or provide access to the signed-in session. [Connector behavior](../connector/README.md) · [Platform power guidance](power.md)

## System and stack

```mermaid
flowchart LR
    Web["Owner's browser"] -->|HTTPS and owner login| Site["Caddy on Akamai Linode"]
    Site -->|Owner API| App["Node workspace and run queue"]
    App <--> DB[("SQLite on persistent disk")]
    App -->|Chat and optional embeddings| AI["Akamai Inference"]
    App -->|Public metadata and README excerpts| GH["GitHub API"]
    App -->|Report and HTML download| Web
    Helper["Paired laptop helper"] -->|Outbound HTTPS poll, receipt or explicit upload| Site
    Site -->|Device API| App
    Helper -->|Create new text report| Folder["Owner-selected folder"]
    Helper -->|Optional report opening| Editor["TextEdit or Notepad"]
    Helper -->|Separately granted and confirmed| Desktop["Three fixed native actions"]
```

Every device exchange starts at the laptop. The cloud returns an eligible operation in the poll response. The folder's absolute path and local OS credentials stay on the laptop. The Linux desktop and human terminal each have their own authenticated viewer. The optional preview origin serves generated single-file pages under a restrictive sandbox policy. These are separate from the device API. [Gateway](../deploy/device-gateway.py) · [Desktop](../deploy/desktop.md) · [Terminal](../deploy/terminal.md) · [Preview](../deploy/preview.md)

| Layer | Hackathon implementation | Why it fits |
| --- | --- | --- |
| Owner interface | React 19, Vite 7, browser polling, server-side history, controls and artifact downloads | A fresh browser can rediscover runs and device delivery states. |
| Cloud service | Node.js 24, built-in HTTP server and SQLite, one Linux systemd service bound to loopback behind Caddy | One deployable process and one queue on a small Linode. A separate model service handles inference. |
| State | SQLite in WAL mode with full synchronous writes at `/var/lib/cloudhand/runtime.sqlite` | Jobs, evidence snapshots, usage, devices, inbox items and delivery state survive a normal service restart on the same disk. |
| Model and research | Akamai model discovery and chat, optional Akamai embeddings for history search, fixed GitHub API origin, a deterministic HTML generator | Sources, retrieved evidence and test results can be inspected independently of the model's prose. |
| Local helper | Downloadable Python 3.10+ application using the standard library, a native folder/file chooser, OS-specific editor launch and a local SQLite receipt store | Runs in the user's session over outbound HTTPS. The cloud connector needs no inbound port or full desktop session. |
| Deployment | Staged builds, previous release retained, systemd service account, Caddy HTTPS | Server state and the server-side inference credential live outside the release directory. |

See the versions and actual service settings in the [package manifest](../package.json), [systemd unit](../deploy/cloudhand.service), [deployment guide](../deploy/README.md) and [Akamai Inference product description](https://www.akamai.com/products/akamai-inference).

### Directory structure

```text
src/
  main.jsx, useCloudRuntime.js, RunControls.jsx   website, history and run controls
  Handoff.jsx, useHandoff.js                      device pairing, inbox and delivery
  LaptopAction.jsx, laptopActions.js             native action selection and confirmation
  ResearchArtifact.jsx                           source-based prototype download
server/
  index.mjs, run-controls.mjs                    HTTP API, persistence and scheduling
  repository-research.mjs                        GitHub evidence and artifact generation
  inference.mjs, embeddings.mjs                  Akamai model and history search
  handoffs.mjs                                   token, inbox and device work validation
  computer-use.mjs, mac-apps.mjs                 workspace-local computer adapters
  private-model.mjs, PrivateChat.swift           Apple on-device inference
connector/
  connector.py, power.py                         pairing, delivery, sharing and power checks
  README.md, test_connector.py, test_power.py    owner setup and helper checks
scripts/
  package-connector.py, check-handoff.py         downloadable ZIP and integration check
deploy/
  cloudhand.service, device-gateway.py           persistent service and TLS gateway rules
  desktop.md, terminal.md, preview.md            separate Linux workspace surfaces
docs/
  open-source.md, power.md, demo.md              upstream comparison, hardware and evidence
```

## Cloud agent harness

1. **Admit the job.** The browser submits the task, model, attachments and optional report destination. The service records the request and its requested delivery together. A unique client request ID lets the browser retry a submission without starting a second job. A conflicting use of the same ID is rejected.
2. **Claim a runnable attempt.** SQLite records the queued and working states. The service permits two active jobs and 128 queued, paused or working jobs combined. A later turn in the same conversation waits behind an active turn or an earlier paused turn. Each attempt has its own ID and abort signal.
3. **Gather evidence.** A request such as “Research 10 public GitHub repositories for AI agents and build a prototype” selects the repository workflow. The service retrieves up to 30 public, non-fork, non-archived results and inspects up to three bounded README excerpts. It records the query, retrieval time, available fields and source links. Missing documentation, partial results and rate limits constrain what the report can claim.
4. **Build and check the artifact.** The service turns those records into standalone, filterable HTML and exercises its filter. If a reviewed excerpt documents the recognized tool-loop pattern, the page also implements that pattern with two local statistics tools, a fixed step limit and a visible trace. The run saves the evidence, artifact kind and test result before inference. The prototype uses the saved snapshot and runs offline. Upstream repository code is never installed or executed.
5. **Produce and deliver.** Akamai Inference selects a candidate, an optional alternative and a reason from the collected evidence. The service checks each source number and the stated basis, then renders canonical repository names and links from the snapshot. A tool-loop recommendation requires a matching reviewed excerpt. An invalid selection produces an evidence-only report. The service appends source references and its test result. A successful prototype run exposes an authenticated HTML download and the written report. An approved laptop delivery carries the report as a new `.txt` file. Waiting for a laptop consumes no cloud execution slot.
6. **Reconnect or recover.** Closing the tab leaves the server job running. The website can pause, resume or cancel a model run. Resuming a paused attempt starts a fresh model call and can incur additional usage. On a service restart, queued work stays queued and paused work stays paused. A previously working model attempt is marked interrupted for an explicit retry, which can reuse its saved research snapshot. Attempt IDs fence stale completions. Fixed tool operations do not automatically replay after an interruption.

The worker performs a defined research workflow and a catalog of reviewed workspace tools. Generated text and selected skill instructions cannot expand the laptop protocol. Keeping a workspace alive for hours is feasible on the Linode. An autonomous, multi-hour software project would additionally need isolated workers, resumable steps and enforced network, file and cost limits. [Run scheduler](../server/run-controls.mjs) · [Akamai model request](../server/inference.mjs) · [Research workflow](../server/repository-research.mjs) · [Tool catalog](../server/tools.mjs) · [Workflow checks](../server/research-workflow.test.mjs)

## Laptop connector and authorization

**Pairing.** An authenticated owner creates a single-use random 32-byte code valid for ten minutes. The local setup asks for the site's HTTPS address, the code, a device label, the destination folder and optional permissions. The service exchanges the code for a distinct device token and stores its hash. The helper validates TLS and refuses redirects. On macOS the credential file and state directory have owner-only permissions. On Windows the token uses DPAPI for the current user. Starting the helper automatically at sign-in is an explicit local choice. [Connector implementation](../connector/connector.py) · [Server protocol](../server/handoffs.mjs)

**Receiving a report.** The website identifies the paired device, safe basename and optional open-in-editor choice for the delivery. The service lends one pending report to that device for 90 seconds. The helper verifies the approved directory's identity and confines the write to a new `.txt` basename. It stages the file, creates the destination without replacing an existing file, records the result locally, then acknowledges the lease. A repeated delivery can reuse the receipt if its content and destination agree. Three failed lease attempts exhaust automatic retries. A saved report and an editor window are separate outcomes. The helper only attempts the optional editor launch once. [File handling and receipt code](../connector/connector.py) · [Handoff states](../src/Handoff.jsx)

**Sharing a local input.** The person at the laptop selects one existing nonempty UTF-8 `.txt` file of up to 6,000 bytes and confirms the destination site. The shared item moves into the cloud inbox. The website can attach it to the next model request or delete the inbox copy. The output-folder grant authorizes new report creation only. The website cannot search that folder or choose an existing file to upload. Revoking the device removes its inbox items. Earlier chat attachments and reports already saved on disk have separate lifetimes. [Local sharing instructions](../connector/README.md) · [Inbox API](../server/handoffs.mjs)

**Acting on the physical desktop.** A separate local grant enables three fixed operations on a supported Mac or Windows desktop. The owner can ask “Open Calculator on my laptop,” choose a paired device and confirm on the website. The other choices are opening the system text editor and centering the main display's pointer. The message proposes the operation. Only confirmation creates a device request. The server checks the grant, recent contact and device state. Both pending approval and the subsequent execution lease have 90-second windows. Helpers that support the expiration check receive the lease deadline, record the attempt and recheck time immediately before the OS action. A laptop that wakes after the deadline skips the action. If the result cannot be confirmed, the website can show an unknown outcome and the system avoids automatic replay. This path accepts no app name, coordinates, arbitrary command or screenshot request. The receipt represents the helper's OS result. A person watching the actual device can verify the visible effect. [Website confirmation](../src/LaptopAction.jsx) · [Protocol checks](../server/handoffs.test.mjs) · [Local receipt and adapter checks](../connector/test_connector.py)

**Device state.** A recent successful poll means the helper was reachable within 35 seconds. A missed heartbeat could mean sleep, a stopped helper, a network failure or a disabled device. The owner can pause or unpair a device, and can pause, cancel or retry a delivery where its state allows. A pause or revocation invalidates outstanding server-side authorization. It cannot undo a file that was already written or close a window already opened. Up to 12 active devices, 12 inbox files per device and 32 pending report deliveries per device bound the demo workspace. [State and limits](../server/handoffs.mjs)

## Closed-lid operation

| Physical state | Cloud behavior | Laptop behavior |
| --- | --- | --- |
| Mac asleep, Windows asleep, laptop off, or helper stopped | The Linode continues accepted cloud steps and keeps the result. | File delivery waits for the helper to reconnect. |
| Mac in an Apple-supported closed-display configuration | Cloud jobs continue independently. | With compatible external display/input, power, ventilation and an awake signed-in session, the helper can run. Hardware and peripheral approval matter. |
| Windows laptop closed under an owner- or IT-selected plugged-in policy that keeps it awake | Cloud jobs continue independently. | Delivery depends on the actual power state. Modern Standby can suspend ordinary desktop apps even with some networking active. |
| Optional thermal checks enabled | The cloud keeps the result available. | The helper requires verified AC power and nominal thermal state. Missing readings defer local work. On Windows the supplied adapter reports AC state but lacks a trusted thermal reading. |

The helper leaves OS sleep, wake and lid policies under the owner's control. The optional gate cannot certify airflow or physical lid position. A locked session can restrict interaction even while the computer is awake. Use the platform-specific guide for documented setup, hardware assumptions, safeguards and distinctions between simulated and physical observations. [macOS and Windows power guide](power.md)

## Threat model

The trust boundary includes one workspace owner, the configured Linode service and administrator, the paired local user, and Akamai Inference when cloud inference is selected. GitHub content and model responses are inputs. A party holding the website's owner credentials can act across the entire workspace. A device credential authorizes that device's narrow protocol. [Deployment authentication](../deploy/README.md) · [Gateway and device enforcement](../deploy/device-gateway.py) · [Protocol enforcement](../server/handoffs.mjs)

| Risk or failure | Current control | Remaining exposure or deployment decision |
| --- | --- | --- |
| A leaked browser or device credential | Caddy protects owner routes with HTTPS and operator authentication. Only exact device POSTs reach the device API with their own credential. Browser-origin device requests and device tokens on operator routes are rejected. Server-side revocation stops future device use. | A stolen operator login has broad authority. For multiple owners, add individual identities, MFA, tenancy and permission checks on each resource. |
| A model, README or file supplies misleading instructions | The research run passes untrusted evidence to the model with action tools disabled. Code outside the model determines actions, adds the actual source links and generates the tested artifact. | The model can still misinterpret a source. Readers can inspect the cited records and their retrieval limits. |
| A report tries to escape the approved folder, overwrite an existing file or be delivered twice | Safe basenames, directory identity checks, exclusive publication, lease validation and a local receipt constrain each write. A failure remains visible. | The declared support target is an ordinary local filesystem such as APFS or NTFS. A write already performed can outlive its acknowledgment or a later revocation. |
| A local document reaches an unintended audience | Selection and confirmation happen on the laptop. The owner separately selects each cloud attachment. Requests and tokens have endpoint and size limits. | The VM operator can access stored text. Attached text goes to the chosen model. Define retention, backup handling and deletion across all copies before broader use. |
| A helper, page or generated file gains broad desktop authority | Fixed executable/app choices and checked inputs constrain connector effects. Preview content uses a separate origin. The human terminal and Linux desktop use separately configured authentication. | The signed-in local account and server administrator remain trusted. The prototype has no adversarial-code worker or tenant isolation. |
| A stale approval triggers a surprise local action | A distinct local grant, per-action website confirmation, recent contact, short expiry, active-session checks and a local receipt restrict the operation. Queued approvals expire and an unconfirmed leased action is never automatically replayed. | A pause or revocation can race an OS operation already in progress. Real-device observations are needed to establish the visible result on each supported platform. |
| Loss of connectivity, scheduler crash or VM loss | Durable run records, attempt fencing and delivery receipts support retries and reconnects. Fixed queue bounds limit contention. | A single VM and disk are a failure domain. A verified restore, independent backups and a monitored replacement deployment are prerequisites for stronger availability claims. |

## OSS references and product positioning

Omnara's event and inbox model and GSV's machine capabilities are the closest architecture references. Open Cowork and the distinct NextCoWork project show native session and plugin designs. OpenDesk illustrates a paired native adapter. Rig supplies durable approval examples. Playwright offers repeatable browser verification. Browser Use and OpenHands warrant isolated workers before integrating them. gVisor is a candidate isolation boundary for such workers. The detailed comparison records the reviewed revision and license, where to inspect each feature, and what CloudHand would actually reuse. [Open-source comparison and implementation evidence](open-source.md)

| Existing approach | What it already demonstrates | CloudHand's emphasis |
| --- | --- | --- |
| Claude Cowork | Cloud tasks can continue when a laptop closes. Connected local folders are accessible through the desktop app while open. | Show exactly which local input the person uploaded, which new report the laptop accepted and when the local step can proceed. [Anthropic's cross-device documentation](https://support.claude.com/en/articles/15520349-use-claude-cowork-on-web-desktop-and-mobile) |
| Manus Cloud Computer | A persistent Ubuntu environment can be managed from the dashboard and accessed through a web terminal or SSH. | Connect the cloud research result to a permissioned native handoff, and let the owner inspect the report, portable prototype and delivery separately. [Manus Cloud Computer guide](https://help.manus.im/en/articles/15392128-how-to-set-up-and-access-your-cloud-computer) |
| Conventional remote desktop | An operator can view and control an awake host. CloudHand also exposes that experience for its hosted Linux desktop. | A queued, inspectable job can produce an artifact while the operator is away and wait for a different computer to accept delivery. [Cloud workspace desktop](../deploy/desktop.md) |

The defensible hackathon claim is a specific combination a judge can verify on an owner-operated Akamai workspace. The service records where the research came from, a tested artifact the judge can open offline, and a separate receipt for the file saved by the laptop. Market leadership, broad desktop autonomy and comparative performance would require different evidence.

## Implementation roadmap and acceptance

| Build order | Work and dependency | Acceptance condition |
| --- | --- | --- |
| 1. Establish the cloud workspace | Deploy the website, persistent queue, storage, model discovery and inference. | A second authenticated browser can reopen the same server run after the first closes. |
| 2. Produce an inspectable artifact | Add the bounded GitHub retrieval, evidence checkpoint, generator and model report. This can proceed alongside the helper once the run ID and report format are agreed. | The report identifies sources and coverage. The downloaded HTML works offline and its declared tests match its behavior. |
| 3. Connect one personal device | Pair the outbound helper, choose a destination, voluntarily share an input and opt in to the editor if desired. | A device token is scoped to its endpoint. The local file remains absent while the helper is offline and appears only in its approved folder after reconnection. |
| 4. Exercise interruption and consent | Wire in pause, cancellation, retry, revocation and visible receipts. | A paused cloud run and a paused delivery can be resumed separately. Replayed acknowledgments and occupied filenames do not overwrite files. |
| 5. Rehearse the hosted path | Use the published HTTPS site, actual model service, a second browser and a real consenting laptop. Record cloud status, file contents and any visible native result separately. | The [demo record](demo.md) identifies which hosted actions and which operating systems were observed. The [sponsor rubric](demo-sponsor.md) maps the evidence to judging criteria. |

A short live demonstration starts with a disconnected helper and an approved report delivery, closes the research tab, and opens the same run elsewhere. Show its source links and open the HTML with networking disabled. Reconnect the helper, show the new report in its chosen folder, and compare it with the hosted reply. With a separately granted, awake test laptop, confirm a Calculator request and show that computer's screen. If the physical device is unavailable, show the saved cloud output and the actual pending delivery state. Hardware behavior can be demonstrated separately on the exact Mac or Windows model under test. [Live demo and recorded results](demo.md)

### Beyond the hackathon

1. **Make one installation dependable.** Ship signed and notarized Mac packaging and Authenticode-signed Windows packaging. Test native delivery and permissions on both OSes across lock, disconnect, restart, disk-full and supported closed-lid conditions. Add encrypted backup and restore drills, credential rotation, retention controls, and audit events with a clear deletion policy. Gate release on retrieving an earlier result from a restored backup and on revocation tests.
2. **Support multiple people and devices.** Add individual identities through OIDC/passkeys, device-bound credentials, workspace membership and authorization by owner, device, action and artifact. Move the queue to a transactional worker database when more than one Linode is needed. Version large artifacts in Akamai Object Storage with per-workspace access and expiry. Gate release on being able to restore a workspace and prove two accounts cannot access one another's data. [Akamai Object Storage](https://techdocs.akamai.com/cloud-computing/docs/object-storage)
3. **Expand the cloud worker.** Run each approved browser or build task in a disposable unprivileged worker with a fresh profile, no owner credentials, limited egress, bounded time/compute/storage and explicit output paths. Store a typed plan, step observations, artifacts and approvals so compatible steps can resume from checkpoints. Use pinned browser tests to show the actual output. Gate expansion on resource-limit, cancellation, worker teardown and restore tests. [Candidate worker and browser designs](open-source.md)
4. **Add higher-value local actions.** Begin with a user-requested draft, export or update in one named app. Bind each approval to the device, exact operation, input, output and expiration. Use per-platform OS permissions, previews of edits, conditional writes and fresh approval for external side effects. More capable native adapters require their own local controls, revocation tests and named hardware evidence. A useful product metric is the fraction of approved tasks completed with the requested artifact and a matching local receipt, broken down by cloud and device failures.
