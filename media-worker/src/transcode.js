const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");

const execFileAsync = promisify(execFile);

async function probeDuration(inputPath) {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      inputPath
    ]);
    const val = parseFloat(stdout.trim());
    return Number.isFinite(val) ? Number(val.toFixed(1)) : 0;
  } catch {
    return 0;
  }
}

async function transcodeVideo(inputPath, outputMp4Path, outputThumbPath) {
  const durationSeconds = await probeDuration(inputPath);

  await execFileAsync(
    "ffmpeg",
    [
      "-y",
      "-i", inputPath,
      "-vf", "scale='min(720,iw)':-2",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "28",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      "-b:a", "96k",
      "-movflags", "+faststart",
      outputMp4Path
    ],
    { maxBuffer: 10 * 1024 * 1024 }
  );

  const seekSec = durationSeconds > 1 ? Math.min(1, durationSeconds / 2).toFixed(2) : "0";
  const extractThumb = async (ss) => {
    await execFileAsync("ffmpeg", [
      "-y",
      "-ss", ss,
      "-i", outputMp4Path,
      "-frames:v", "1",
      "-vf", "scale='min(720,iw)':-2",
      "-q:v", "4",
      outputThumbPath
    ]);
  };

  await extractThumb(seekSec);
  if (!fs.existsSync(outputThumbPath) || fs.statSync(outputThumbPath).size === 0) {
    await extractThumb("0");
  }

  return { durationSeconds };
}

module.exports = { transcodeVideo };
