# AI Video Editor for Windows

Open **Settings** to set the speech buffer, subtitles, original audio volume, and background music volume. The **Model** and **Effort** controls are in the AI Assistant panel. **Choose music** adds a local audio file to the current video. It loops across the edited playback and export, with the original audio still in the mix. Changing the speech buffer or speech track clears pending suggestions so you can run a fresh review.

Ask in chat to add a persistent control, for example “Add a slider to keep the first 10 seconds of my videos.” The saved checkbox, slider, or dropdown appears in **Settings → Custom settings**, where you can change or remove it. Custom settings can guide cut review, protect the opening or ending, and guide subtitle and YouTube text style.

Open **AI Video Editor.exe** from this folder. The editor runs in its own Windows window using the installed WebView2 Runtime and Node.js 22+. The sign-in buttons use your Windows default browser. It finds FFmpeg, faster-whisper, and editing preferences in the neighboring **AI Video Editor** tools folder. Set `VIDEO_EDITOR_TOOLS` to that folder if you move it.

1. Drop a video into the window or choose **Open video**. The preview shows the current import step and its progress. Click the preview to play or pause. Drag the playhead to scrub, zoom in for fine placement, or use the frame buttons. Move the red playhead to each end of the range and choose **Mark in** or **Mark out** from the timeline’s right-click menu. Choose **Copy** to duplicate the range, **Cut** to move it, or **Add cut** to remove it. Right-click the destination and choose **Paste** to insert the clip before that frame. The same menu opens with **Shift+F10** from the focused timeline and offers **Undo**. **Reset timeline** clears cuts, pasted clips, and markers. Use **Crop** to change the frame and **Volume** to adjust the preview and exported audio.
2. Select **Continue with ChatGPT**, allow ChatGPT plan access in the browser, and return to the app. Use the send icon or **Enter** to ask a question, even with no video open. With a video open, choose the microphone track when available and click **Review AI cuts** to use your saved preferences. The app reuses a saved cut list when it matches the original source. For new clips it detects speech locally and offers gaps for review with two seconds of padding around speech. Type in the chatbox to give custom edit instructions to ChatGPT. Use **Jump** to inspect a cut or **Preview edit** to play through it, then choose **Approve selected**. Run **Review AI cuts** again whenever you want another pass. By default, the app translates non-English speech into English subtitles, skips spoken English, and preserves the source audio. HDR footage is tone-mapped to SDR and variable-rate footage is normalized to the timeline rate.
3. Before the first upload, click **Connect YouTube** to open Google Cloud in your browser. Create a **Desktop app** OAuth client in a Google Cloud project with **YouTube Data API v3** enabled. If the Google consent screen is in testing, add the Google account that owns your channel as a test user. Download the Desktop app client JSON and drop it onto the editor's **YouTube** panel. Finish Google sign-in in the browser. After setup, **Connect YouTube** opens Google sign-in directly.
4. **Upload privately** renders the current edit, creates a title, description, and custom thumbnail, and uploads with **Private** visibility. **Export MP4** saves a local copy in **Exports** next to the app. If the upload is interrupted, click **Upload privately** again with the same edit. If the video has already uploaded and only the thumbnail failed, the retry applies to the same video.

The app opens one video at a time. Closing the editor window stops active work immediately and clears its working timeline and review state. Completed MP4s and thumbnails remain in **Exports**. An interrupted YouTube upload may already appear in YouTube Studio if YouTube received it before the app closed. On a mixed soundtrack, the local transcript may include game dialogue. Review the suggestions against the source before applying them.

For English subtitles, select your separate microphone under **Settings → Speech track**. Confirm **Selected track is my microphone** if it is unlabeled. Click **Preview subtitles** to see translations as you play or scrub. The same subtitles are burned into the MP4 at export. When the source matches a saved player subtitle analysis, the editor can use it for an existing mixed recording. For a new mixed recording, the editor needs a separate microphone track to reliably exclude game dialogue.

## Publishing the source

The app stores sign-in credentials and chat history in Windows-protected storage under `%LOCALAPPDATA%\AI Video Editor`. Keep downloaded Google OAuth JSON files outside the checkout. The Git ignore rules exclude generated media, local configuration, and compiled binaries.

To build the Windows launcher from source, place the .NET Framework Core and WinForms assemblies and the x64 loader from the Microsoft WebView2 NuGet package beside the source. Run the Windows .NET Framework C# compiler from the project folder.

```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 '/out:AI Video Editor.exe' /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:Microsoft.Web.WebView2.Core.dll /reference:Microsoft.Web.WebView2.WinForms.dll Launcher.cs EditorWorkers.cs
```

[Microsoft WebView2 SDK package](https://www.nuget.org/packages/Microsoft.Web.WebView2)

[Google OAuth Desktop apps](https://developers.google.com/identity/protocols/oauth2/native-app) · [YouTube API setup](https://developers.google.com/youtube/data/guides/authentication) · [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)
# AI-Video-Editor
