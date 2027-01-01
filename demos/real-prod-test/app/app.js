import { createPomodoroEngine } from './pomodoro-core.mjs';

const engine = createPomodoroEngine();
const $ = (id) => document.getElementById(id);
const clock = $('clock');
const startButton = $('start-button');
const pauseButton = $('pause-button');
const resetButton = $('reset-button');
const completedSessionsCount = $('summary-count');
const ring = $('ring-progress');
const circumference = 2 * Math.PI * 152;
const dots = [...document.querySelectorAll('.session-dots span')];
let intervalId = null;
let lastTickAt = 0;
let previousMode = 'work';

ring.style.strokeDasharray = String(circumference);

function render() {
  const state = engine.getState();
  const isWork = state.mode === 'work';
  const totalSeconds = (isWork ? 25 : 5) * 60;
  const minutes = Math.floor(state.remainingSec / 60);
  const seconds = state.remainingSec % 60;
  const phase = isWork ? 'Tập trung' : 'Nghỉ ngơi';

  clock.textContent = state.formatted;
  clock.setAttribute('aria-label', `Còn ${minutes} phút ${seconds} giây`);
  document.title = `${state.formatted} · ${phase} | Focus Studio`;
  document.body.dataset.mode = state.mode;
  ring.style.strokeDashoffset = String(circumference * (1 - state.remainingSec / totalSeconds));
  startButton.disabled = state.running;
  pauseButton.disabled = !state.running;
  $('start-label').textContent = state.remainingSec === totalSeconds ? 'Bắt đầu' : 'Tiếp tục';
  $('phase-label').textContent = isWork ? 'THỜI GIAN TẬP TRUNG' : 'MỘT CHÚT THẢNH THƠI';
  $('timer-status').textContent = state.running
    ? (isWork ? 'Bạn đang dành thời gian cho điều quan trọng' : 'Thả lỏng. Bạn đã làm rất tốt.')
    : (state.remainingSec === totalSeconds ? 'Sẵn sàng khi bạn sẵn sàng' : 'Tạm dừng một chút cũng không sao');
  completedSessionsCount.textContent = String(state.completedSessions);
  $('session-label').textContent = isWork
    ? `Phiên tập trung ${String(state.completedSessions + 1).padStart(2, '0')}`
    : `Nghỉ sau phiên ${String(state.completedSessions).padStart(2, '0')}`;
  $('encouragement').textContent = state.completedSessions === 0
    ? 'Mọi tiến bộ đều bắt đầu từ một phiên.'
    : `Bạn đã hoàn thành ${state.completedSessions} phiên. Từng bước một nhé.`;

  for (const mode of ['work', 'break']) {
    const active = state.mode === mode;
    $(`${mode}-mode`).classList.toggle('active', active);
    $(`${mode}-step`).classList.toggle('current', active);
    if (active) $(`${mode}-mode`).setAttribute('aria-current', 'step');
    else $(`${mode}-mode`).removeAttribute('aria-current');
  }
  const filledDots = state.completedSessions === 0 ? 0 : ((state.completedSessions - 1) % 4) + 1;
  dots.forEach((dot, index) => dot.classList.toggle('complete', index < filledDots));

  if (previousMode !== state.mode) {
    $('announcement').textContent = isWork
      ? 'Hết giờ nghỉ. Bắt đầu phiên tập trung 25 phút tiếp theo.'
      : 'Hoàn thành một phiên tập trung. Nghỉ ngơi 5 phút nhé.';
    previousMode = state.mode;
  }
}

function advanceClock() {
  const now = Date.now();
  const elapsedSeconds = Math.max(0, Math.floor((now - lastTickAt) / 1000));
  if (elapsedSeconds === 0) return;
  lastTickAt += elapsedSeconds * 1000;

  // Catch up across phase boundaries when the browser throttles a background tab.
  let pendingSeconds = elapsedSeconds;
  while (pendingSeconds > 0 && engine.getState().running) {
    const step = Math.min(pendingSeconds, engine.getState().remainingSec);
    engine.tick(step);
    pendingSeconds -= step;
  }
  render();
}

function start() {
  if (engine.getState().running) return;
  engine.start();
  lastTickAt = Date.now();
  intervalId = window.setInterval(advanceClock, 250);
  $('announcement').textContent = 'Đồng hồ đang chạy.';
  render();
}

function pause() {
  if (!engine.getState().running) return;
  advanceClock();
  engine.pause();
  window.clearInterval(intervalId);
  intervalId = null;
  $('announcement').textContent = 'Đã tạm dừng đồng hồ.';
  render();
}

function reset() {
  window.clearInterval(intervalId);
  intervalId = null;
  engine.reset();
  previousMode = 'work';
  $('announcement').textContent = 'Đã đặt lại đồng hồ về 25 phút và số phiên về 0.';
  render();
}

startButton.addEventListener('click', start);
pauseButton.addEventListener('click', pause);
resetButton.addEventListener('click', reset);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && engine.getState().running) advanceClock();
});
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return;
  if (event.code === 'Space' || event.key === ' ') {
    const focusedControl = target?.closest('button, a, [role="button"]');
    if (focusedControl && ![startButton, pauseButton, resetButton].includes(focusedControl)) return;
    event.preventDefault();
    engine.getState().running ? pause() : start();
  } else if (event.key?.toLowerCase() === 'r') {
    event.preventDefault();
    reset();
  }
});

render();
