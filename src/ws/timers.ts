// Active in-memory timers keyed by room code (Phase 1 single-instance)
const roomTimers = new Map<string, NodeJS.Timeout>();

// Cancels any running timer for a room
export function clearRoomTimer(code: string): void {
  const existing = roomTimers.get(code);
  if (existing) {
    clearTimeout(existing);
    roomTimers.delete(code);
  }
}

// Replaces any existing timer for a room and runs onExpire after delayMs
export function scheduleRoomTimer(
  code: string,
  delayMs: number,
  onExpire: () => Promise<void>
): void {
  clearRoomTimer(code);

  const timer = setTimeout(async () => {
    roomTimers.delete(code);
    try {
      await onExpire();
    } catch (err) {
      console.error(`Timer callback error for room ${code}:`, err);
    }
  }, delayMs);

  roomTimers.set(code, timer);
}