// gyro.js — phone orientation from DeviceOrientation, as a three.js camera quaternion.
// The quaternion is in an arbitrary "device world" frame (y = up from gravity, yaw reference arbitrary,
// especially on iOS). Only use it RELATIVE to a QR fix (see PoseFusion in spectator.js).
import * as THREE from 'three';

const zee = new THREE.Vector3(0, 0, 1);
const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -90deg about X: camera looks out of the back of the phone
const euler = new THREE.Euler();
const q0 = new THREE.Quaternion();

export class GyroTracker {
  constructor() {
    this.quaternion = new THREE.Quaternion();
    this.has = false;
    this.lastEvent = 0;
    this._on = this._on.bind(this);
  }

  /** Must be called from a user gesture (button tap) — iOS asks for permission here. */
  async start() {
    const DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      const r = await DOE.requestPermission();
      if (r !== 'granted') throw new Error('motion-permission-denied');
    }
    window.addEventListener('deviceorientation', this._on, true);
  }

  stop() { window.removeEventListener('deviceorientation', this._on, true); }

  _screenAngle() {
    const a = (screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0;
    return THREE.MathUtils.degToRad(a);
  }

  _on(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    const alpha = THREE.MathUtils.degToRad(e.alpha);
    const beta = THREE.MathUtils.degToRad(e.beta);
    const gamma = THREE.MathUtils.degToRad(e.gamma);
    euler.set(beta, alpha, -gamma, 'YXZ');
    this.quaternion.setFromEuler(euler);
    this.quaternion.multiply(q1);
    this.quaternion.multiply(q0.setFromAxisAngle(zee, -this._screenAngle()));
    this.has = true;
    this.lastEvent = performance.now();
  }
}
