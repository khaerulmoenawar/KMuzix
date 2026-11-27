// Downloadable High-Res 1080x1350 Studio Share Card PNG Generator (for Stories / TikTok / WhatsApp)
import { STAGES } from './scoring.js';

export function downloadShareCard({
  modeLabel = 'UNLIMITED',
  won = true,
  stageIndex = 0,
  score = 1000,
  streak = 1,
  difficultyLabel = 'Medium',
  trackTitle = '',
  trackArtist = '',
  spoilerFree = false,
  dailySummary = null, // Optional: { dateKey, totalScore, results: [{ won, stageIndex, diff }] }
}) {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Deep Obsidian Charcoal backdrop (SongPulse 3.0 Apple Music Pink palette)
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#130c10');
  bg.addColorStop(0.55, '#0a0a0d');
  bg.addColorStop(1, '#060608');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle volumetric liquid spotlight
  const spotColor = won ? 'rgba(250, 45, 85, 0.24)' : 'rgba(239, 68, 68, 0.2)';
  const spot = ctx.createRadialGradient(W / 2, 160, 20, W / 2, 420, 680);
  spot.addColorStop(0, spotColor);
  spot.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = spot;
  ctx.fillRect(0, 0, W, H);

  // Frosted console frame
  const rx = 86;
  const ry = 120;
  const rw = W - rx * 2;
  const rh = H - 240;
  roundRect(ctx, rx, ry, rw, rh, 48);
  ctx.fillStyle = 'rgba(20, 20, 25, 0.92)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.stroke();

  // Brand header
  ctx.fillStyle = '#fa2d55';
  ctx.font = '700 30px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`SONGPULSE · ${modeLabel.toUpperCase()}`, W / 2, 224);

  if (dailySummary) {
    // Daily 5 Full Summary Card
    ctx.fillStyle = '#f3efe9';
    ctx.font = '700 84px "Space Grotesk", sans-serif';
    ctx.fillText(`${dailySummary.totalScore.toLocaleString()}`, W / 2, 360);

    ctx.fillStyle = '#a69e94';
    ctx.font = '600 32px "JetBrains Mono", monospace';
    ctx.fillText(`OUT OF 6,000 PTS · ${dailySummary.dateKey}`, W / 2, 415);

    const rowYStart = 510;
    dailySummary.results.forEach((r, idx) => {
      const y = rowYStart + idx * 112;
      roundRect(ctx, rx + 64, y, rw - 128, 86, 20);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.fillStyle = '#a69e94';
      ctx.font = '600 28px "JetBrains Mono", monospace';
      ctx.fillText(`#${idx + 1}  ${r.diff.toUpperCase()}`, rx + 96, y + 53);

      ctx.textAlign = 'right';
      if (r.won) {
        const st = STAGES[r.stageIndex];
        ctx.fillStyle = r.stageIndex === 0 ? '#f5a623' : '#26cf84';
        ctx.font = '700 32px "JetBrains Mono", monospace';
        ctx.fillText(`${st.label}  ·  +${r.score} pts`, rx + rw - 96, y + 53);
      } else {
        ctx.fillStyle = '#e5534b';
        ctx.font = '700 32px "JetBrains Mono", monospace';
        ctx.fillText('MISSED  ·  0 pts', rx + rw - 96, y + 53);
      }
    });
  } else {
    // Single Round Card
    const stageText = won ? STAGES[stageIndex]?.label || '15s' : 'MISSED';
    ctx.fillStyle = won ? (stageIndex === 0 ? '#f5a623' : '#26cf84') : '#e5534b';
    ctx.font = '700 132px "Space Grotesk", sans-serif';
    ctx.fillText(stageText, W / 2, 420);

    ctx.fillStyle = '#f3efe9';
    ctx.font = '600 36px "Plus Jakarta Sans", sans-serif';
    const headline = won
      ? stageIndex === 0
        ? '0.1s INSTINCT RECOGNITION'
        : 'NAMED THE TRACK'
      : 'OUT OF CLUES';
    ctx.fillText(headline, W / 2, 488);

    // 5-stage visual bar ladder
    const barW = rw - 140;
    const barX = rx + 70;
    const barY = 580;
    const gap = 14;
    let curX = barX;
    STAGES.forEach((st, idx) => {
      const segW = ((barW - gap * 4) * st.pctWidth) / 100;
      roundRect(ctx, curX, barY, segW, 56, 12);
      if (won && idx === stageIndex) {
        ctx.fillStyle = idx === 0 ? '#f5a623' : '#26cf84';
      } else if (won && idx < stageIndex) {
        ctx.fillStyle = 'rgba(229, 83, 75, 0.55)';
      } else if (!won) {
        ctx.fillStyle = 'rgba(229, 83, 75, 0.45)';
      } else {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      }
      ctx.fill();

      ctx.fillStyle = '#a69e94';
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(st.label, curX + segW / 2, barY + 94);
      curX += segW + gap;
    });

    // Stats strip
    const statY = 760;
    const cols = [
      { label: 'SCORE', value: `+${score}` },
      { label: 'TIER', value: difficultyLabel.toUpperCase() },
      { label: 'STREAK', value: `${streak}🔥` },
    ];
    cols.forEach((c, i) => {
      const cx = rx + 165 + i * 288;
      ctx.fillStyle = '#8b8379';
      ctx.font = '600 24px "JetBrains Mono", monospace';
      ctx.fillText(c.label, cx, statY);
      ctx.fillStyle = '#f3efe9';
      ctx.font = '700 44px "Space Grotesk", sans-serif';
      ctx.fillText(c.value, cx, statY + 58);
    });

    // Track reveal footer (or spoiler-free badge)
    roundRect(ctx, rx + 70, 910, rw - 140, 150, 26);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.fill();
    if (!spoilerFree && trackTitle) {
      ctx.fillStyle = '#f3efe9';
      ctx.font = '700 36px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(truncate(trackTitle, 32), W / 2, 976);
      ctx.fillStyle = '#a69e94';
      ctx.font = '500 28px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(truncate(trackArtist, 36), W / 2, 1024);
    } else {
      ctx.fillStyle = '#a69e94';
      ctx.font = '600 30px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Can you name a song in 0.1 seconds?', W / 2, 996);
    }
  }

  // Watermark bottom
  ctx.textAlign = 'center';
  ctx.fillStyle = '#736c63';
  ctx.font = '600 26px "JetBrains Mono", monospace';
  ctx.fillText('songpulse · guess the song from 0.1s', W / 2, H - 56);

  const link = document.createElement('a');
  link.download = `songpulse-score-${Date.now()}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function truncate(str, n) {
  return str.length > n ? str.slice(0, n - 1) + '…' : str;
}
