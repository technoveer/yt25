
const express = require('express');
const cors = require('cors');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Helper to check if cookies file exists
const getCookiePath = () => {
    const cookiePath = path.join(__dirname, 'cookies.txt');
    if (fs.existsSync(cookiePath)) {
        return cookiePath;
    }
    return null;
};

function valid(url) {
  return /youtube\.com|youtu\.be/.test(url || '');
}

function clean(name) {
  return (name || 'audio')
    .replace(/[^a-zA-Z0-9_\-. ]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, yt_dlp: true });
});

app.get('/api/stream', async (req, res) => {
  let tmpDir = '';
  try {
    const url = req.query.url;
    const title = clean(req.query.title);

    console.log(`[Request] URL: ${url}`);

    if (!valid(url)) {
      return res.status(400).json({ error: 'Invalid URL' });
    }

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytmp3-'));
    const outputTemplate = path.join(tmpDir, '%(title)s.%(ext)s');

    // Step 1: Check video duration
    const cookiePath = getCookiePath();
    const durationCheckArgs = [
      '--get-duration',
      '--no-playlist',
      '--no-warnings',
      '--ignore-errors',
      url
    ];

    if (cookiePath) {
        durationCheckArgs.unshift('--cookies', cookiePath);
    }

    console.log(`[Info] Running yt-dlp duration check...`);
    const checkProcess = spawn('yt-dlp', durationCheckArgs);
    
    let durationStr = '';
    let checkErr = '';
    
    checkProcess.stdout.on('data', (data) => {
      durationStr += data.toString();
    });

    checkProcess.stderr.on('data', (data) => {
      checkErr += data.toString();
    });

    checkProcess.on('close', (code) => {
      const rawDuration = durationStr.trim();
      console.log(`[Info] Duration output: "${rawDuration}", Code: ${code}`);

      if (!rawDuration && code !== 0) {
        console.error(`[Error] Duration check failed: ${checkErr}`);
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch(e) {}
        return res.status(400).json({ 
            error: 'Failed to fetch video information', 
            details: checkErr.split('\n')[0] || 'Unknown yt-dlp error'
        });
      }

      // Handle cases where duration check might return empty but code is 0 (unlikely but safe)
      if (!rawDuration) {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch(e) {}
          return res.status(400).json({ error: 'Could not retrieve video duration' });
      }

      // Duration parsing logic
      const parts = rawDuration.split(':').map(Number);
      let durationInSeconds = 0;
      
      if (parts.length === 3) {
        durationInSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
      } else if (parts.length === 2) {
        durationInSeconds = parts[0] * 60 + parts[1];
      } else if (parts.length === 1) {
        durationInSeconds = parts[0];
      }

      console.log(`[Info] Video Duration: ${durationInSeconds} seconds`);

      const MAX_DURATION = 30 * 60; // 30 minutes

      if (durationInSeconds > MAX_DURATION) {
        console.log(`[Blocked] Video exceeds 30m limit`);
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch(e) {}
        return res.status(400).json({ 
          error: 'Video is too long', 
          details: 'Videos longer than 30 minutes are not allowed.' 
        });
      }

      // Step 2: Conversion
      console.log(`[Info] Starting conversion...`);
      const args = [
        '-f', 'ba/bestaudio/best',
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', '0',
        '--no-playlist',
        '--no-warnings',
        '-o', outputTemplate,
        url
      ];

      if (cookiePath) {
          args.unshift('--cookies', cookiePath);
      }

      const ytdlp = spawn('yt-dlp', args);
      let err = '';

      ytdlp.stderr.on('data', d => {
        err += d.toString();
      });

      ytdlp.on('close', convCode => {
        const files = fs.readdirSync(tmpDir).filter(f => f.endsWith('.mp3'));

        if (convCode !== 0 || files.length === 0) {
          console.error(`[Error] Conversion failed: ${err}`);
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch(e) {}
          return res.status(500).json({ error: 'Audio conversion failed', details: err.split('\n')[0] });
        }

        const mp3 = path.join(tmpDir, files[0]);
        const stat = fs.statSync(mp3);

        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': stat.size,
          'Content-Disposition': `attachment; filename="${title}.mp3"`
        });

        const stream = fs.createReadStream(mp3);
        stream.pipe(res);
        stream.on('close', () => {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch(e) {}
        });
      });
    });

  } catch (e) {
    console.error(`[Critical] ${e.message}`);
    if (tmpDir) try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch(err) {}
    res.status(500).json({ error: 'Server error', details: e.message });
  }
});

app.listen(PORT, () => {
  console.log('Server running on', PORT);
});
