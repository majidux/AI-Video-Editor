# AI Video Editor

## Rust desktop builds

The `rust-desktop` branch adds a Tauri host under `rust/`. It reuses the editor UI and Node.js media service. The Windows C# launcher continues to work separately.

### Download a build

Open [GitHub Actions](https://github.com/majidux/AI-Video-Editor/actions), choose **Build Rust desktop**, then open the successful run for your commit. Under **Artifacts**, download the ZIP for your computer and extract it.

| Artifact | Installer |
| --- | --- |
| AI-Video-Editor-Windows-x64 | Choose either the NSIS EXE or the MSI |
| AI-Video-Editor-Mac-Apple-Silicon | DMG for M-series Macs |
| AI-Video-Editor-Mac-Intel | DMG for Intel Macs |

These are private test builds. They are not signed for public distribution or notarized by Apple. The workflow retains downloads for seven days. It does not create public releases. Push changes to the Rust project, workflow or shared editor files to start another build. No local Rust compiler is required.

### Runtime setup

The packages include Node.js, FFmpeg and FFprobe. Exports go to the user's Videos or Movies folder under `AI Video Editor/Exports`. App settings and sign-in data are separate from the C# edition.

For speech analysis and transcription, set `VIDEO_EDITOR_TOOLS` to the existing tools directory before launching the app. It can contain optional editing instructions in `AGENTS.md` and cached models under `tools/faster-whisper`. Provide a Python environment with NumPy and faster-whisper in `.venv` there, or set `VIDEO_EDITOR_PYTHON` to the Python executable. The models and personal settings are excluded from GitHub builds.

## Original Windows editor

Open **Settings** to set the speech buffer, subtitles, original audio volume, and background music volume. The **Model** and **Effort** controls are in the AI Assistant panel. **Choose music** adds a local audio file to the current video. It loops across the edited playback and export, with the original audio still in the mix. Changing the speech buffer or speech track clears pending suggestions so you can run a fresh review.

Start a chat message with `/addsetting` to create a persistent control. For example, send `/addsetting Add a slider from 0 to 30 seconds, default to 10 seconds, and protect that part of my intro from AI cuts.` The saved checkbox, slider, or dropdown appears in **Settings → Custom settings**, where you can change or remove it. Custom settings can guide cut review, protect the opening or ending, and guide subtitle style.

Open **AI Video Editor.exe** from this folder. The editor runs in its own Windows window using the installed WebView2 Runtime and Node.js 22+. ChatGPT sign-in uses your Windows default browser. It finds FFmpeg, faster-whisper, and editing preferences in the neighboring **AI Video Editor** tools folder. Set `VIDEO_EDITOR_TOOLS` to that folder if you move it.

1. Drop one or more videos into the window or choose **Open videos**. The preview shows the current import step and its progress. Click the preview to play or pause. Drag the playhead to scrub, zoom in for fine placement, or use the frame buttons. Move the red playhead to each end of the range and choose **Mark** from the right-click menu at each point, or press **M**. Either direction works. A third mark starts a new selection. **Reset mark** clears the selection. Choose **Copy** to duplicate the range, **Cut** to move it, or **Add cut** to remove it. Right-click the destination and choose **Paste** to insert the clip before that frame. The same menu opens with **Shift+F10** from the focused timeline and offers **Undo**. **Reset timeline** clears cuts, pasted clips, and markers. Use **Crop** to change the frame and **Volume** to adjust the preview and exported audio.
2. Select **Continue with ChatGPT**, allow ChatGPT plan access in the browser, and return to the app. Use the send icon or **Enter** to ask a question, even with no video open. With a video open, choose the microphone track when available and click **Review AI cuts** to use your saved preferences. The app reuses a saved cut list when it matches the original source. For new clips it detects speech locally and offers gaps for review with two seconds of padding around speech. Type in the chatbox to give custom edit instructions to ChatGPT. Use **Jump** to inspect a cut or **Preview edit** to play through it, then choose **Approve selected**. Run **Review AI cuts** again whenever you want another pass. By default, the app translates non-English speech into English subtitles, skips spoken English, and preserves the source audio. HDR footage is tone-mapped to SDR and variable-rate footage is normalized to the timeline rate.
3. Import multiple files together or add more later. Each video has a separate row in the timeline stack. Click its name to preview it or drag across its filmstrip to scrub. Right-click and choose **Copy all** or mark a range and choose **Copy**. Switch to the main timeline and right-click where you want to **Paste**. The first video is main by default. Choose **Make main** to change it. **Export MP4** saves the main timeline in **Exports** next to the app.

Closing the editor clears all working timelines and stops active work. Completed MP4s remain in **Exports**. On a mixed soundtrack, the local transcript may include game dialogue.

For English subtitles, select your separate microphone under **Settings → Speech track**. Confirm **Selected track is my microphone** if it is unlabeled. If you record your microphone alone on OBS Track 2, enable **Use Audio 2 for my OBS microphone** to select it automatically in compatible OBS recordings. Click **Preview subtitles** to see translations as you play or scrub. The same subtitles are burned into the MP4 at export. When the source matches a saved player subtitle analysis, the editor can use it for an existing mixed recording. For a new mixed recording, the editor needs a separate microphone track to reliably exclude game dialogue.

## Publishing the source

The app stores sign-in credentials and chat history in Windows-protected storage under `%LOCALAPPDATA%\AI Video Editor`. The Git ignore rules exclude generated media, local configuration, and compiled binaries.

To build the Windows launcher from source, place the .NET Framework Core and WinForms assemblies and the x64 loader from the Microsoft WebView2 NuGet package beside the source. Run the Windows .NET Framework C# compiler from the project folder.

```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 '/out:AI Video Editor.exe' /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:Microsoft.Web.WebView2.Core.dll /reference:Microsoft.Web.WebView2.WinForms.dll Launcher.cs EditorWorkers.cs
```

[Microsoft WebView2 SDK package](https://www.nuget.org/packages/Microsoft.Web.WebView2)

[Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)
# AI-Video-Editor

## Private YouTube uploads

Connect YouTube in the assistant panel. On first setup, enable YouTube Data API v3 in Google Cloud, create a Desktop app OAuth client, and drop its JSON file onto the YouTube panel. Complete authorization in the default browser. Keep the JSON outside this repository. The app saves the client configuration and sign-in tokens in the protected account store.

Sign in to ChatGPT and choose **Upload privately**. This exports the main timeline and uses samples of the rendered video, the edit conversation and available transcript to generate the title, description and thumbnail. The editor saves the MP4 and JPEG locally and uploads the video with private visibility. Retry the same edit in this session to resume an interrupted upload or retry its thumbnail. **Export MP4** only saves the local video.
