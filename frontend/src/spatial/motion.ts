export function easeOutQuart(t: number): number {
  const k = Math.max(0, Math.min(1, t));
  return 1 - (1 - k) ** 4;
}

export function easeOutQuint(t: number): number {
  const k = Math.max(0, Math.min(1, t));
  return 1 - (1 - k) ** 5;
}

export function rubberBand(value: number, limit: number): number {
  if (limit <= 0) return 0;
  return limit * Math.tanh(value / limit);
}

export interface SpringCurve {
  position(ms: number): number;
  velocity(ms: number): number;
  duration: number;
}

export function solveSpring(
  responseSec: number,
  dampingRatio: number,
  displacement: number,
  velocityPerMs = 0,
  positionTolerance = 0.001,
  velocityTolerance = 0.0005,
): SpringCurve {
  if (Math.abs(displacement) <= positionTolerance && Math.abs(velocityPerMs) <= velocityTolerance) {
    return { position: () => 0, velocity: () => 0, duration: 1 };
  }
  const omega = (2 * Math.PI) / (responseSec * 1000);
  const zeta = dampingRatio;
  let position: (t: number) => number;
  let velocity: (t: number) => number;

  if (Math.abs(zeta - 1) < 1e-6) {
    const b = velocityPerMs + omega * displacement;
    position = t => Math.exp(-omega * t) * (displacement + b * t);
    velocity = t => Math.exp(-omega * t) * (b - omega * (displacement + b * t));
  } else if (zeta < 1) {
    const decay = zeta * omega;
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const b = (velocityPerMs + decay * displacement) / damped;
    position = t => Math.exp(-decay * t) * (displacement * Math.cos(damped * t) + b * Math.sin(damped * t));
    velocity = t => {
      const cos = Math.cos(damped * t);
      const sin = Math.sin(damped * t);
      return Math.exp(-decay * t) * ((b * damped - decay * displacement) * cos - (displacement * damped + decay * b) * sin);
    };
  } else {
    const root = Math.sqrt(zeta * zeta - 1);
    const fast = -omega * (zeta + root);
    const slow = -omega * (zeta - root);
    const slowWeight = (velocityPerMs - fast * displacement) / (slow - fast);
    const fastWeight = displacement - slowWeight;
    position = t => slowWeight * Math.exp(slow * t) + fastWeight * Math.exp(fast * t);
    velocity = t => slowWeight * slow * Math.exp(slow * t) + fastWeight * fast * Math.exp(fast * t);
  }

  let duration = 900;
  for (let t = 2; t <= 900; t += 2) {
    if (Math.abs(position(t)) <= positionTolerance && Math.abs(velocity(t)) <= velocityTolerance) {
      duration = t;
      break;
    }
  }
  return { position, velocity, duration: Math.max(1, duration) };
}
