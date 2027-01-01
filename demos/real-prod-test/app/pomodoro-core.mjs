/** Create a standalone Pomodoro timer. Each finished phase starts the next in full. */
export function createPomodoroEngine({ workMinutes = 25, breakMinutes = 5 } = {}) {
  function toSeconds(minutes, name) {
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
      throw new RangeError(`${name} must be a positive, finite number.`);
    }
    const seconds = Math.round(minutes * 60);
    if (!Number.isSafeInteger(seconds) || seconds < 1) {
      throw new RangeError(`${name} must represent at least one whole second.`);
    }
    return seconds;
  }

  const durations = {
    work: toSeconds(workMinutes, 'workMinutes'),
    break: toSeconds(breakMinutes, 'breakMinutes'),
  };
  let mode = 'work';
  let remainingSec = durations.work;
  let running = false;
  let completedSessions = 0;

  function getState() {
    const minutes = String(Math.floor(remainingSec / 60)).padStart(2, '0');
    const seconds = String(remainingSec % 60).padStart(2, '0');
    return { mode, remainingSec, running, completedSessions, formatted: `${minutes}:${seconds}` };
  }

  function start() {
    running = true;
    return getState();
  }

  function pause() {
    running = false;
    return getState();
  }

  function reset() {
    mode = 'work';
    remainingSec = durations.work;
    running = false;
    completedSessions = 0;
    return getState();
  }

  function tick(seconds = 1) {
    if (!running) return getState();
    if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < 0) {
      throw new RangeError('seconds must be a non-negative, safe integer.');
    }
    remainingSec = Math.max(0, remainingSec - seconds);
    if (remainingSec === 0) {
      if (mode === 'work') completedSessions += 1;
      mode = mode === 'work' ? 'break' : 'work';
      remainingSec = durations[mode];
    }
    return getState();
  }

  return { start, pause, reset, tick, getState };
}
