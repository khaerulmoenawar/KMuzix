// Real-Time AI Rival Engine for Instant 1v1 Versus Practice (Uses exact same Versus Arena HUD & ELO!)
import { STAGES, DIFF_MULTIPLIERS } from './scoring.js';

export const AI_RIVALS = {
  easy: {
    id: 'ai-easy',
    name: 'DJ Santai',
    avatar: '🦊',
    color: '#38bdf8',
    elo: 920,
    solveRates: { easy: 0.9, medium: 0.78, hard: 0.6, expert: 0.42, impossible: 0.28 },
    stageRange: [2, 4], // Typically solves around 2s–15s
    reactionSpeed: [0.35, 0.72],
  },
  pro: {
    id: 'ai-pro',
    name: 'Vinyl Hunter',
    avatar: '⚡',
    color: '#26cf84',
    elo: 1260,
    solveRates: { easy: 0.96, medium: 0.9, hard: 0.82, expert: 0.68, impossible: 0.5 },
    stageRange: [1, 3], // Typically solves around 0.5s–8s
    reactionSpeed: [0.2, 0.52],
  },
  legend: {
    id: 'ai-legend',
    name: '0.1s Cyborg',
    avatar: '👑',
    color: '#e5534b',
    elo: 1620,
    solveRates: { easy: 0.99, medium: 0.96, hard: 0.91, expert: 0.85, impossible: 0.72 },
    stageRange: [0, 2], // Terrifying 0.1s–2s instincts!
    reactionSpeed: [0.14, 0.36],
  },
};

export class AiVersusController {
  constructor() {
    this.timers = [];
    this.active = false;
  }

  stop() {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
    this.active = false;
  }

  scheduleRound({ rivalKey = 'pro', track, roundDurationSec = 30, onStage, onTyping, onSolved, onFailed, onReaction }) {
    this.stop();
    this.active = true;
    const rival = AI_RIVALS[rivalKey] || AI_RIVALS.pro;
    const diff = track?.difficulty || 'medium';
    const willSolve = Math.random() < (rival.solveRates[diff] ?? 0.75);

    const [minSt, maxSt] = rival.stageRange;
    const diffBias = diff === 'easy' ? 0 : diff === 'medium' ? 0 : diff === 'hard' ? 1 : 2;
    const targetStage = Math.min(4, Math.max(0, minSt + Math.floor(Math.random() * (maxSt - minSt + 1)) + Math.floor(diffBias * 0.6)));

    const totalMs = roundDurationSec * 1000;
    const [minFrac, maxFrac] = rival.reactionSpeed;
    const solveDelayMs = Math.round(totalMs * (minFrac + Math.random() * (maxFrac - minFrac)));

    // Schedule realistic progressive stage reveals so opponent badge feels alive
    const steps = willSolve ? targetStage : 4;
    for (let s = 1; s <= steps; s++) {
      const at = Math.max(1200, Math.round((solveDelayMs * s) / (steps + 1)));
      this.timers.push(
        setTimeout(() => {
          if (!this.active) return;
          onStage(s);
        }, at)
      );
    }

    // Brief "typing..." pulse 1.3s before committing
    const typingAt = Math.max(900, solveDelayMs - 1350);
    this.timers.push(
      setTimeout(() => {
        if (!this.active) return;
        onTyping(true);
      }, typingAt)
    );

    // Commit result
    this.timers.push(
      setTimeout(() => {
        if (!this.active) return;
        onTyping(false);
        if (willSolve) {
          const base = STAGES[targetStage]?.basePoints || 200;
          const mult = DIFF_MULTIPLIERS[diff] || 1;
          const speedFrac = Math.max(0, 1 - solveDelayMs / totalMs);
          const pts = Math.round(base * mult) + Math.round(speedFrac * 320);
          onSolved({ stageIndex: targetStage, elapsedMs: solveDelayMs, points: pts });
          if (targetStage <= 1 && Math.random() < 0.65 && onReaction) {
            onReaction({ emoji: targetStage === 0 ? '⚡' : '🔥', fromName: rival.name, fromAvatar: rival.avatar });
          }
        } else {
          onFailed();
          if (Math.random() < 0.55 && onReaction) {
            onReaction({ emoji: '💀', fromName: rival.name, fromAvatar: rival.avatar });
          }
        }
      }, solveDelayMs)
    );
  }
}

export const aiRival = new AiVersusController();
