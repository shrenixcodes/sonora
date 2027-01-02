/** The screen's refresh rate, for motion that is drawn on every second or third refresh. */

const SAMPLE_FRAMES = 20;

/**
 * Refreshes per second, from the times of a run of frames. Frames the busy
 * page skipped are left out, so they do not read as a slower screen.
 */
export function rateFromFrames(times: number[]): number {
  const gaps = times.slice(1).map((time, i) => time - times[i]).filter((gap) => gap > 0);
  if (gaps.length === 0) return 60;
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  const steady = gaps.filter((gap) => gap < median * 1.5);
  return 1000 / (steady.reduce((sum, gap) => sum + gap, 0) / steady.length);
}

/** Measured anew each time, as the window can move to another screen. Takes a fraction of a second. */
export function measureRefreshRate(): Promise<number> {
  return new Promise((resolve) => {
    const times: number[] = [];
    const sample = (time: number) => {
      times.push(time);
      if (times.length > SAMPLE_FRAMES) resolve(rateFromFrames(times));
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}
