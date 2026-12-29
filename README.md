# Cliprverse for Claude

Find moments in your own videos by what was said, turn them into editable clips, and export them, from a conversation with Claude. Cliprverse is a video editor for Mac. This plugin connects Claude to the Cliprverse app running on the same Mac.

## What you need

- A Mac with Apple silicon and macOS 14 or later
- **The Cliprverse app, version 1.0.22 or later, installed and open.** It is a separate download from [cliprverse.com](https://cliprverse.com). This plugin does not contain the editor and cannot edit video without it.
- Node.js 18 or later ([nodejs.org](https://nodejs.org))
- Claude Code, or Claude Cowork running on this Mac. Ordinary Claude chat does not load plugins that run on your computer.

Windows and Linux are not supported, because the Cliprverse app is for Mac only.

## Set up

1. Install Cliprverse and open it.
2. Install the Cliprverse plugin in Claude.
3. Ask Claude: "List my Cliprverse videos."

If you already connected Claude with **Settings → Connect your AI** in Cliprverse, use that connection or this plugin, not both. Otherwise Claude sees two sets of Cliprverse tools.

## Try it

1. "Import /Users/me/Movies/interview.mp4 into Cliprverse and tell me when the transcript is ready."
2. "Find where we talk about pricing in my newest Cliprverse video, and make a tall clip of it called Pricing."
3. "Show me clip 1, take out the pauses, and use the clean caption style."
4. "Check clip 1 for problems. If there are none, export it and tell me where the file is."

## Tools

| Tool | What it does | Changes something? |
|---|---|---|
| `list_videos` | Lists the videos in your library | No |
| `import_video` | Adds a video file from this Mac and transcribes it | Adds |
| `wait_for_video` | Waits for current work and returns its status | No |
| `read_transcript` | Reads what is said, with times | No |
| `search_transcript` | Finds words in a transcript | No |
| `get_clips` | Shows a video's clips, and where exported files are | No |
| `create_clips` | Makes draft clips from chosen times | Adds |
| `update_clip` | Changes a clip: times, framing, captions, shape, pauses. In 1.0.22 this removes its earlier exported file | Changes |
| `rename_clip` | Replaces a clip's title | Changes |
| `view_clip` | Shows still frames of a clip | No |
| `check_clip` | Measures technical problems | No |
| `export_clip` | Makes an MP4 file on this Mac. In 1.0.22 a new export replaces the clip's earlier one | Changes |
| `stop_work` | Cancels work that is running | Cancels |

Original recordings are never changed. There is no tool to delete, upload or post anything. The plugin does not generate images, video, voices or music.

## What it runs, sends and fetches

- **Runs:** one readable Node.js file, `server/index.js`, for as long as Claude keeps it open. It has no dependencies, installs nothing, and has no hooks or background jobs.
- **Sends:** your request, such as a file path, a clip time or a title, to the Cliprverse app at `http://127.0.0.1:48137` on this Mac. It first checks that Cliprverse is what answers there. Every 30 seconds it also sends a short "still here" message with the name of the Claude app, so Cliprverse can show that Claude is connected.
- **Fetches:** nothing from the internet.
- **Files:** it does not open, write or delete files itself. It asks the Cliprverse app to import or export the video you name.
- **Speech recognition and face detection** run in the Cliprverse app, on your Mac.

## Troubleshooting

- **"Cliprverse is not open on this Mac":** open the app, then try again. You do not need to restart Claude.
- **"Another program is answering":** another program is using port 48137. Quit it and reopen Cliprverse.
- **A video is not found:** give the full path of the file, starting with `/`.
- **The video is on another disk:** add it in the Cliprverse app, which asks before making a copy.
- **An earlier export is gone:** in Cliprverse 1.0.22, changing an exported clip, or exporting it again, removes its earlier MP4 file. Copy the file elsewhere first if you want to keep it.
- **Work takes long:** transcribing and exporting run in the background. Ask Claude for the status.

Help: [cliprverse.com/support.html](https://cliprverse.com/support.html) or support@cliprverse.com. Use the same address to report a security problem.

## Privacy Policy

Full policy: [cliprverse.com/privacy.html](https://cliprverse.com/privacy.html). Terms: [cliprverse.com/terms.html](https://cliprverse.com/terms.html).

- **Collection and use:** the plugin only talks to the Cliprverse app on this Mac, at 127.0.0.1. It sends nothing to Cliprverse's own servers and contains no analytics. Video processing happens on your Mac.
- **What Claude receives:** the results of the tools you use. These can include video file names, transcripts, clip titles, file paths and still frames. Anthropic handles them under its own privacy policy and your Claude settings. Video and audio files are not sent.
- **Storage and retention:** the plugin stores nothing. The Cliprverse app keeps your library on your Mac until you delete it, and notes the name of the connected Claude app and when it last connected.
- **Third parties:** none, apart from Anthropic as described above.
- **Contact:** support@cliprverse.com

## License

See the LICENSE file. The Cliprverse app has its own terms.
