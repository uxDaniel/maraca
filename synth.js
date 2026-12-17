// Maraca and pandereta: physical models that run on the audio thread.
//
// Maraca: seeds fly inside a hollow gourd, driven by the phone's accelerometer. Each time a seed
// hits the shell it plays one short grain. The grain's timbre is the minimum-phase
// response of a real, public domain maraca recording (Wikimedia Commons, Maracas.ogg).

const IR_RATE = 48000;
const IR = [4286,5224,-4283,-9999,-4124,3779,6486,4349,468,-2766,-3101,-952,623,276,-414,-85,619,904,602,-138,-808,-739,-69,599,826,204,-764,-1121,-329,885,1201,448,-490,-886,-591,192,783,535,-256,-623,-197,352,417,45,-334,-313,30,230,91,-72,-27,97,112,33,24,53,-16,-169,-268,-210,-28,221,394,359,120,-186,-369,-335,-88,205,305,138,-121,-220,-77,150,231,112,-81,-160,-65,60,93,24,-55,-46,27,69,24,-59,-63,55,200,224,82,-126,-260,-220,-36,127,165,91,-3,-10,57,101,63,-23,-85,-88,-45,-6,0,1,27,73,116,129,69,-38,-103,-91,-45,-8,24,40,28,14,21,42,53,54,39,3,-51,-81,-59,-17,20,41,52,57,37,2,-27,-30,-15,-5,4,10,11,6,0,2,11,13,8,1,-6,-7,1,8,6,0,-4,-1,5,6,2,-1,-1,1,4,3,1,-1,-1,-1,0,1,1,1,0,0,0,0,0,0,0,0,0,0];

const SEEDS = 90;
const RADIUS = 0.03;      // m, inside of the gourd
const STEP = 16;          // audio samples per physics step
const VARIANTS = 24;      // different spots of the shell, each with its own colour
const MAX_ACCEL = 160;    // m/s²
const GAIN = 2.94;        // loudness: how hard the mix pushes into the limiter
const LOOKAHEAD = 64;     // samples (about 1.3 ms) the limiter sees in advance
const CALM = 6;           // m/s², hand movement that counts as shaking
const STILL_DRAG = 60;    // 1/s, extra braking of the seeds once the hand stops

// What both instruments share: accelerometer input, mix buffer and limiter.
class Instrument {
  constructor(rate) {
    this.rate = rate;
    this.dt = STEP / rate;
    this.target = [0, 9.8, 0];
    this.acc = [0, 0, 0];
    this.smooth = 1 - Math.exp(-this.dt / 0.004);
    this.size = 4096;     // ring buffer, longer than one grain plus one block
    this.L = new Float32Array(this.size);
    this.R = new Float32Array(this.size);
    this.pos = 0;
    this.env = 0;
    this.release = Math.exp(-1 / (0.03 * rate));
    this.attack = 1 - Math.exp(-4 / LOOKAHEAD);
    this.gain = 1;
    this.fade = -0.7 * rate;  // silent while everything first drops into place
  }

  setAccel(x, y, z) {
    const m = Math.hypot(x, y, z);
    const k = m > MAX_ACCEL ? MAX_ACCEL / m : 1;
    this.target = [x * k, y * k, z * k];
  }

  tap() {}

  render(left, right) {
    const n = left.length;
    for (let o = 0; o < n; o += STEP) this.step(o);
    const mask = this.size - 1;
    for (let i = 0; i < n; i++) {
      // Limiter: turns the gain down just before a peak, so the mix can be loud without
      // harsh clipping. The soft clip only catches what is left.
      const p = this.pos, ahead = (p + LOOKAHEAD) & mask;
      const level = Math.max(Math.abs(this.L[ahead]), Math.abs(this.R[ahead]));
      this.env = Math.max(level, this.env * this.release);
      const want = this.env > 1 ? 1 / this.env : 1;
      this.gain += (want - this.gain) * (want < this.gain ? this.attack : 0.02);
      const g = this.fade < 0 ? 0 : this.gain;
      if (this.fade < 0) this.fade++;
      left[i] = softClip(g * this.L[p]);
      right[i] = softClip(g * this.R[p]);
      this.L[p] = 0; this.R[p] = 0;
      this.pos = (p + 1) & mask;
    }
  }
}

class MaracaSynth extends Instrument {
  constructor(rate) {
    super(rate);
    this.grains = makeGrains(rate);
    // Stop detector: how much the hand is moving. It looks at the change of the
    // acceleration as well as its size, so it stays high through a whole shake, gentle
    // ones too, and falls within a few milliseconds when the hand stops.
    this.slow = [0, 9.8, 0];       // gravity, as seen by the phone
    this.prev = [0, 9.8, 0];
    this.jerk = [0, 0, 0];
    this.motion = 0;
    this.calm = 1;                 // 1 while shaking, towards 0 when the hand is still
    this.kSlow = 1 - Math.exp(-this.dt / 0.4);
    this.kJerk = 1 - Math.exp(-this.dt / 0.02);
    this.kFall = Math.exp(-this.dt / 0.025);
    this.len = this.grains[0][0].length;
    this.seeds = [];
    for (let i = 0; i < SEEDS; i++) {
      this.seeds.push({
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        // Seeds pile up, so each one meets a "wall" at its own depth in the pile.
        r: RADIUS * (0.5 + 0.5 * Math.random()),
        mass: 0.6 + 0.8 * Math.random(),
      });
    }
  }

  hit(strength, x, offset) {
    const bright = Math.min(1, strength * 0.8);
    const v = (Math.random() * VARIANTS) | 0;
    const soft = this.grains[v][0], hard = this.grains[v][1];
    const amp = GAIN * strength * (0.1 + 0.9 * this.calm) * (Math.random() < 0.5 ? -1 : 1);
    const pan = 0.5 + 0.3 * x / RADIUS;
    const s = amp * (1 - bright), h = amp * bright;
    const l = Math.sqrt(1 - pan), r = Math.sqrt(pan);
    let p = (this.pos + LOOKAHEAD + offset) & (this.size - 1);
    for (let i = 0; i < this.len; i++) {
      const y = s * soft[i] + h * hard[i];
      this.L[p] += y * l;
      this.R[p] += y * r;
      p = (p + 1) & (this.size - 1);
    }
  }

  step(offset) {
    const { dt, acc, target, smooth } = this;
    for (let k = 0; k < 3; k++) acc[k] += (target[k] - acc[k]) * smooth;
    let dev = 0, jerk = 0;
    for (let k = 0; k < 3; k++) {
      this.slow[k] += (acc[k] - this.slow[k]) * this.kSlow;
      this.jerk[k] += ((acc[k] - this.prev[k]) / dt - this.jerk[k]) * this.kJerk;
      this.prev[k] = acc[k];
      dev += (acc[k] - this.slow[k]) ** 2;
      jerk += this.jerk[k] ** 2;
    }
    // A shake at about 3 Hz gives the same value at every point of the stroke.
    const m = Math.sqrt(dev + jerk / 360);
    this.motion = Math.max(m, this.motion * this.kFall);
    this.calm = Math.min(1, this.motion / CALM);
    const ax = -acc[0] * dt, ay = -acc[1] * dt, az = -acc[2] * dt;
    // When the hand stops, the seeds settle quickly instead of falling in one late rattle.
    const drag = 1 - (1.2 + STILL_DRAG * (1 - this.calm)) * dt;
    for (const s of this.seeds) {
      s.vx = (s.vx + ax) * drag; s.vy = (s.vy + ay) * drag; s.vz = (s.vz + az) * drag;
      s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
      const d = Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z);
      if (d <= s.r) continue;
      const nx = s.x / d, ny = s.y / d, nz = s.z / d;
      s.x = nx * s.r; s.y = ny * s.r; s.z = nz * s.r;
      const vn = s.vx * nx + s.vy * ny + s.vz * nz;
      if (vn <= 0) continue;
      let tx = s.vx - vn * nx, ty = s.vy - vn * ny, tz = s.vz - vn * nz;
      const vt = Math.sqrt(tx * tx + ty * ty + tz * tz);
      const when = offset + ((Math.random() * STEP) | 0);
      if (vn > 0.1) {
        this.hit(s.mass * Math.pow(vn, 1.2), nx * RADIUS, when);
        // Seeds are rough: they bounce a little, and in a slightly random direction.
        const e = vn * (0.15 + 0.6 * Math.random()), j = vn * 0.7;
        s.vx = tx * 0.93 - nx * e + (Math.random() - 0.5) * j;
        s.vy = ty * 0.93 - ny * e + (Math.random() - 0.5) * j;
        s.vz = tz * 0.93 - nz * e + (Math.random() - 0.5) * j;
      } else {
        // In contact: the seed slides and rolls, with small random ticks.
        if (vt > 0.04 && Math.random() < vt * 500 * dt) {
          this.hit(s.mass * 0.25 * Math.pow(vt, 1.2) * Math.random(), nx * RADIUS, when);
        }
        const f = 1 - 11 * dt;
        s.vx = tx * f; s.vy = ty * f; s.vz = tz * f;
      }
    }
  }
}

// Pandereta: eight pairs of small cymbals slide on pins around the frame. They hit the
// frame and each other, and every hit makes the cymbal ring in its own modes. The mode
// groups and ring times were measured on CC0 tambourine recordings (VCSL, VSCO 2 CE).
// A tap on the screen strikes the skin, which also throws the cymbals.
const PAIRS = 8;
const PLAY = 0.0025;      // m, free travel of a cymbal on its pin
const JINGLE_GAIN = 0.42;
//              Hz    level  ring s  spread between cymbals
const MODES = [[1800, 0.09, 0.08, 0.20], [2700, 0.15, 0.10, 0.20], [3600, 0.34, 0.15, 0.10],
  [4180, 0.65, 0.60, 0.04], [4480, 0.60, 0.60, 0.06], [4950, 0.45, 0.55, 0.06],
  [5500, 0.30, 0.25, 0.08], [6080, 1.20, 0.60, 0.025], [6260, 0.70, 0.60, 0.04],
  [7300, 0.45, 0.20, 0.10], [8800, 0.50, 0.22, 0.09], [9900, 0.60, 0.45, 0.04],
  [10250, 0.75, 0.45, 0.04], [10600, 0.65, 0.45, 0.05], [13500, 0.50, 0.18, 0.12],
  [16500, 0.90, 0.30, 0.04]];
//             Hz   level  ring s
const SKIN = [[290, 1.00, 0.22], [462, 0.80, 0.16], [620, 0.55, 0.12], [667, 0.50, 0.12],
  [770, 0.35, 0.09], [1015, 0.40, 0.06], [1480, 0.35, 0.035], [2150, 0.30, 0.02]];

// A set of ringing modes. Each one is a decaying rotation, so hits just add to its state.
class Ringer {
  constructor(modes, rate) {
    const list = modes.filter(m => m[0] < rate * 0.46);
    this.n = list.length;
    this.level = list.map(m => m[1]);
    this.re = new Float64Array(this.n);
    this.im = new Float64Array(this.n);
    this.c = new Float64Array(this.n);
    this.s = new Float64Array(this.n);
    list.forEach(([f, , t60], i) => {
      const d = Math.pow(10, -3 / (t60 * rate)), w = 2 * Math.PI * f / rate;
      this.c[i] = d * Math.cos(w);
      this.s[i] = d * Math.sin(w);
    });
    this.energy = 0;
  }

  hit(strength, spread, damp) {
    for (let i = 0; i < this.n; i++) {
      const a = strength * this.level[i] * (1 - spread * Math.random());
      const ph = (Math.random() - 0.5) * 0.8;
      this.re[i] = this.re[i] * damp + a * Math.sin(ph);
      this.im[i] = this.im[i] * damp + a * Math.cos(ph) * (Math.random() < 0.5 ? -1 : 1);
    }
    this.energy = 1;
  }

  // Adds STEP samples to the mix buffer.
  add(L, R, start, mask, l, r) {
    if (this.energy < 1e-10) return;
    let energy = 0;
    for (let i = 0; i < this.n; i++) {
      const c = this.c[i], s = this.s[i];
      let re = this.re[i], im = this.im[i];
      for (let k = 0; k < STEP; k++) {
        const t = re * c - im * s;
        im = re * s + im * c;
        re = t;
        const p = (start + k) & mask;
        L[p] += re * l;
        R[p] += re * r;
      }
      this.re[i] = re; this.im[i] = im;
      energy += re * re + im * im;
    }
    this.energy = energy;
  }
}

class PanderetaSynth extends Instrument {
  constructor(rate) {
    super(rate);
    this.skin = new Ringer(SKIN, rate);
    this.pairs = [];
    for (let i = 0; i < PAIRS; i++) {
      const th = 2 * Math.PI * (i + 0.5) / PAIRS;
      const pan = 0.5 + 0.3 * Math.cos(th);
      const cymbal = x => ({
        x, v: 0, l: Math.sqrt(1 - pan), r: Math.sqrt(pan),
        ring: new Ringer(MODES.map(([f, a, t, sp]) =>
          [f * (1 + sp * (2 * Math.random() - 1)), a * (0.6 + 0.8 * Math.random()), t * (0.8 + 0.4 * Math.random())]), rate),
      });
      // Pins are loose, so a shake in any direction moves every pair, some more than others.
      this.pairs.push({
        dir: [0.75 * Math.cos(th), 0.75 * Math.sin(th), 0.66],
        play: PLAY * (0.7 + 0.6 * Math.random()),
        a: cymbal(-PLAY / 2), b: cymbal(PLAY / 2),
      });
    }
  }

  tap(strength = 1) {
    this.skin.hit(0.5 * strength, 0.3, 0.5);
    for (const p of this.pairs) {
      p.a.v += (Math.random() - 0.2) * 1.1 * strength;
      p.b.v += (Math.random() - 0.2) * 1.1 * strength;
    }
  }

  strike(c, speed) {
    if (speed > 0.025) c.ring.hit(JINGLE_GAIN * Math.pow(speed, 1.15), 0.6, 0.88);
  }

  step(offset) {
    const { dt, acc, target, smooth } = this;
    for (let k = 0; k < 3; k++) acc[k] += (target[k] - acc[k]) * smooth;
    const mask = this.size - 1, start = this.pos + LOOKAHEAD + offset;
    for (const { dir, play, a, b } of this.pairs) {
      const f = -(acc[0] * dir[0] + acc[1] * dir[1] + acc[2] * dir[2]) * dt;
      for (const c of [a, b]) {
        c.v = (c.v + f) * (1 - 3 * dt);
        c.x += c.v * dt;
        // Against the frame. The cymbal wobbles, so each bounce is a little different.
        const side = c.x > play ? 1 : c.x < -play ? -1 : 0;
        if (side) {
          c.x = side * play;
          if (c.v * side > 0) {
            const v = Math.abs(c.v);
            this.strike(c, v);
            c.v = v < 0.02 ? 0 : -c.v * (0.25 + 0.5 * Math.random());
          }
        }
      }
      // Against each other: equal masses, so they swap speeds and lose some.
      if (a.x > b.x) {
        const mid = (a.x + b.x) / 2, rel = a.v - b.v;
        a.x = b.x = mid;
        if (rel > 0) {
          this.strike(a, rel * 0.7);
          this.strike(b, rel * 0.7);
          const e = 0.3 + 0.4 * Math.random(), avg = (a.v + b.v) / 2;
          a.v = avg - rel * e / 2;
          b.v = avg + rel * e / 2;
        }
      }
      a.ring.add(this.L, this.R, start, mask, a.l, a.r);
      b.ring.add(this.L, this.R, start, mask, b.l, b.r);
    }
    this.skin.add(this.L, this.R, start, mask, 0.7, 0.7);
  }
}

// Clean up to 0.7, then bends smoothly towards full scale.
function softClip(x) {
  const a = Math.abs(x);
  if (a <= 0.7) return x;
  return Math.sign(x) * (0.7 + 0.29 * Math.tanh((a - 0.7) / 0.29));
}

// Two versions (soft = duller, hard = full) of every shell spot, at the device's rate.
function makeGrains(rate) {
  const ratio = IR_RATE / rate;
  const n = Math.floor(IR.length / ratio);
  const base = new Float32Array(n);
  const cut = Math.min(1, 1 / ratio);
  for (let i = 0; i < n; i++) {
    const t = i * ratio;
    const c = Math.round(t);
    let sum = 0;
    for (let k = Math.max(0, c - 16); k <= Math.min(IR.length - 1, c + 16); k++) {
      const u = t - k, a = Math.PI * u * cut;
      sum += IR[k] / 9999 * (u === 0 ? cut : cut * Math.sin(a) / a) * (0.5 + 0.5 * Math.cos(Math.PI * u / 17));
    }
    base[i] = sum;
  }
  const out = [];
  for (let v = 0; v < VARIANTS; v++) {
    const f = 3500 * Math.pow(3.2, Math.random());
    const hard = peakFilter(base, f, (Math.random() - 0.35) * 9, 5, rate);
    const soft = new Float32Array(n);
    const a = 1 - Math.exp(-2 * Math.PI * 5500 / rate);
    let y = 0;
    for (let i = 0; i < n; i++) { y += (hard[i] - y) * a; soft[i] = y * 1.3; }
    out.push([soft, hard]);
  }
  return out;
}

function peakFilter(x, f, db, q, rate) {
  const A = Math.pow(10, db / 40), w = 2 * Math.PI * f / rate;
  const al = Math.sin(w) / (2 * q), c = -2 * Math.cos(w), a0 = 1 + al / A;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const o = ((1 + al * A) * x[i] + c * x1 + (1 - al * A) * x2 - c * y1 - (1 - al / A) * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = o; y[i] = o;
  }
  return y;
}

if (typeof registerProcessor === 'function') {
  registerProcessor('instrumentos', class extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
      super();
      this.all = { maraca: new MaracaSynth(sampleRate), pandereta: new PanderetaSynth(sampleRate) };
      this.synth = this.all[processorOptions.instrument];
      this.old = null;       // the previous instrument, while it fades out
      this.oldGain = 0;
      this.last = currentTime;
      this.port.onmessage = ({ data }) => {
        if (data.tap) this.synth.tap(data.tap);
        else if (data.instrument) this.change(this.all[data.instrument]);
        else {
          this.synth.setAccel(data[0], data[1], data[2]);
          this.last = currentTime;
        }
      };
    }
    change(next) {
      if (next === this.synth) return;
      this.old = this.synth;
      this.oldGain = 1;
      next.target = this.synth.target;
      this.synth = next;
    }
    process(_, [out]) {
      // If the sensor stops (tab hidden, pointer still), let everything settle.
      if (currentTime - this.last > 0.25) this.synth.setAccel(0, 9.8, 0);
      const left = out[0], right = out[1] || new Float32Array(left.length);
      this.synth.render(left, right);
      if (this.old) {
        const l = new Float32Array(left.length), r = new Float32Array(left.length);
        this.old.render(l, r);
        for (let i = 0; i < l.length; i++) {
          this.oldGain = Math.max(0, this.oldGain - 25 / sampleRate);
          left[i] += l[i] * this.oldGain;
          right[i] += r[i] * this.oldGain;
        }
        if (this.oldGain === 0) this.old = null;
      }
      return true;
    }
  });
}
