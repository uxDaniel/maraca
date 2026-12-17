// Maraca: physical model that runs on the audio thread.
// Seeds fly inside a hollow gourd, driven by the phone's accelerometer. Each time a seed
// hits the shell it plays one short grain. The grain's timbre is the minimum-phase
// response of a real, public domain maraca recording (Wikimedia Commons, Maracas.ogg).

const IR_RATE = 48000;
const IR = [4286,5224,-4283,-9999,-4124,3779,6486,4349,468,-2766,-3101,-952,623,276,-414,-85,619,904,602,-138,-808,-739,-69,599,826,204,-764,-1121,-329,885,1201,448,-490,-886,-591,192,783,535,-256,-623,-197,352,417,45,-334,-313,30,230,91,-72,-27,97,112,33,24,53,-16,-169,-268,-210,-28,221,394,359,120,-186,-369,-335,-88,205,305,138,-121,-220,-77,150,231,112,-81,-160,-65,60,93,24,-55,-46,27,69,24,-59,-63,55,200,224,82,-126,-260,-220,-36,127,165,91,-3,-10,57,101,63,-23,-85,-88,-45,-6,0,1,27,73,116,129,69,-38,-103,-91,-45,-8,24,40,28,14,21,42,53,54,39,3,-51,-81,-59,-17,20,41,52,57,37,2,-27,-30,-15,-5,4,10,11,6,0,2,11,13,8,1,-6,-7,1,8,6,0,-4,-1,5,6,2,-1,-1,1,4,3,1,-1,-1,-1,0,1,1,1,0,0,0,0,0,0,0,0,0,0];

const SEEDS = 90;
const RADIUS = 0.03;      // m, inside of the gourd
const STEP = 16;          // audio samples per physics step
const VARIANTS = 24;      // different spots of the shell, each with its own colour
const MAX_ACCEL = 160;    // m/s²
const GAIN = 0.42;
const DRIVE = 7;          // loudness: how hard the mix pushes into the limiter
const LOOKAHEAD = 64;     // samples (about 1.3 ms) the limiter sees in advance

class MaracaSynth {
  constructor(rate) {
    this.rate = rate;
    this.dt = STEP / rate;
    this.target = [0, 9.8, 0];
    this.acc = [0, 0, 0];
    this.smooth = 1 - Math.exp(-this.dt / 0.004);
    this.grains = makeGrains(rate);
    this.len = this.grains[0][0].length;
    this.size = 4096;     // ring buffer, longer than one grain plus one block
    this.L = new Float32Array(this.size);
    this.R = new Float32Array(this.size);
    this.pos = 0;
    this.env = 0;
    this.release = Math.exp(-1 / (0.03 * rate));
    this.attack = 1 - Math.exp(-4 / LOOKAHEAD);
    this.gain = 1;
    this.fade = -0.7 * rate;  // silent while the seeds first drop into place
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

  setAccel(x, y, z) {
    const m = Math.hypot(x, y, z);
    const k = m > MAX_ACCEL ? MAX_ACCEL / m : 1;
    this.target = [x * k, y * k, z * k];
  }

  hit(strength, x, offset) {
    const bright = Math.min(1, strength * 0.8);
    const v = (Math.random() * VARIANTS) | 0;
    const soft = this.grains[v][0], hard = this.grains[v][1];
    const amp = GAIN * strength * (Math.random() < 0.5 ? -1 : 1);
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
    const ax = -acc[0] * dt, ay = -acc[1] * dt, az = -acc[2] * dt;
    const drag = 1 - 1.2 * dt;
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

  render(left, right) {
    const n = left.length;
    for (let o = 0; o < n; o += STEP) this.step(o);
    const mask = this.size - 1;
    for (let i = 0; i < n; i++) {
      // Limiter: turns the gain down just before a peak, so the mix can be loud without
      // harsh clipping. The soft clip only catches what is left.
      const p = this.pos, ahead = (p + LOOKAHEAD) & mask;
      const level = DRIVE * Math.max(Math.abs(this.L[ahead]), Math.abs(this.R[ahead]));
      this.env = Math.max(level, this.env * this.release);
      const want = this.env > 1 ? 1 / this.env : 1;
      this.gain += (want - this.gain) * (want < this.gain ? this.attack : 0.02);
      const g = this.fade < 0 ? 0 : DRIVE * this.gain;
      if (this.fade < 0) this.fade++;
      left[i] = softClip(g * this.L[p]);
      right[i] = softClip(g * this.R[p]);
      this.L[p] = 0; this.R[p] = 0;
      this.pos = (p + 1) & mask;
    }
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
  registerProcessor('maraca', class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.synth = new MaracaSynth(sampleRate);
      this.last = currentTime;
      this.port.onmessage = ({ data }) => {
        this.synth.setAccel(data[0], data[1], data[2]);
        this.last = currentTime;
      };
    }
    process(_, [out]) {
      // If the sensor stops (tab hidden, finger lifted), let the seeds settle.
      if (currentTime - this.last > 0.25) this.synth.setAccel(0, 9.8, 0);
      this.synth.render(out[0], out[1] || new Float32Array(out[0].length));
      return true;
    }
  });
}
