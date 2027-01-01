import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPomodoroEngine } from '../app/pomodoro-core.mjs';

test('Khởi tạo ở chế độ làm việc 25 phút, chưa chạy và chưa hoàn thành phiên nào', () => {
  const engine = createPomodoroEngine();
  const state = engine.getState();

  assert.equal(state.mode, 'work');
  assert.equal(state.remainingSec, 1500);
  assert.equal(state.formatted, '25:00');
  assert.equal(state.running, false);
  assert.equal(state.completedSessions, 0);
});

test('Sau khi bắt đầu và đếm 60 giây, thời gian còn lại là 24:00', () => {
  const engine = createPomodoroEngine();
  engine.start();
  engine.tick(60);

  const state = engine.getState();
  assert.equal(state.remainingSec, 1440);
  assert.equal(state.formatted, '24:00');
});

test('Tạm dừng giữ nguyên thời gian, đặt lại đưa đồng hồ về 25:00 và dừng chạy', () => {
  const engine = createPomodoroEngine();
  engine.start();
  engine.tick(60);
  engine.pause();
  engine.tick(30);

  const paused = engine.getState();
  assert.equal(paused.remainingSec, 1440);
  assert.equal(paused.formatted, '24:00');
  assert.equal(paused.running, false);

  engine.reset();
  const reset = engine.getState();
  assert.equal(reset.remainingSec, 1500);
  assert.equal(reset.formatted, '25:00');
  assert.equal(reset.running, false);
});

test('Hết một phút làm việc, ghi nhận một phiên và chuyển sang nghỉ một phút', () => {
  const engine = createPomodoroEngine({ workMinutes: 1, breakMinutes: 1 });
  engine.start();
  engine.tick(60);

  const state = engine.getState();
  assert.equal(state.mode, 'break');
  assert.equal(state.completedSessions, 1);
  assert.equal(state.remainingSec, 60);
  assert.equal(state.formatted, '01:00');
});
