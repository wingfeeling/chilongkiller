// occluder.js — invisible "body" volume at the performer's position that hides virtual objects behind them.
// The performer's AR phone reports its pose; the body is assumed to stand slightly behind the phone,
// from the floor up to (phone height + headroom). The mesh writes depth but no colour, so the real
// person in the camera image shows through wherever a virtual object is behind them.
import * as THREE from 'three';

export function createPerformerOccluder({
  radius = 0.28,       // body radius, metres
  headroom = 0.30,     // how far above the phone the body reaches
  bodyOffset = 0.25,   // phone is held this far in front of the body
  minHeight = 0.8,
  staleMs = 2000,      // hide when no pose for this long
  debug = false,       // show as translucent magenta for tuning
} = {}) {
  const geo = new THREE.CylinderGeometry(radius, radius, 1, 24);
  geo.translate(0, 0.5, 0); // base on the floor
  const mat = debug
    ? new THREE.MeshBasicMaterial({ color: 0xff00ff, transparent: true, opacity: 0.35 })
    : new THREE.MeshBasicMaterial({ colorWrite: false });
  mat.depthWrite = true;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = -1;      // draw first so later objects behind it fail the depth test
  mesh.visible = false;
  mesh.frustumCulled = false;

  const target = new THREE.Vector3();
  let targetH = minHeight, lastPose = 0, first = true;
  const fwd = new THREE.Vector3(), q = new THREE.Quaternion();

  return {
    mesh,
    /** pose: { p:[x,y,z], q:[x,y,z,w] } of the performer's phone, venue frame. */
    setPose(pose) {
      q.fromArray(pose.q);
      fwd.set(0, 0, -1).applyQuaternion(q); fwd.y = 0;
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1); else fwd.normalize();
      target.set(pose.p[0], 0, pose.p[2]).addScaledVector(fwd, -bodyOffset);
      targetH = Math.max(minHeight, pose.p[1] + headroom);
      lastPose = performance.now();
      if (first) { mesh.position.copy(target); mesh.scale.y = targetH; first = false; }
    },
    update(dtSec) {
      const fresh = performance.now() - lastPose < staleMs && !first;
      mesh.visible = fresh;
      if (!fresh) return;
      const k = 1 - Math.exp(-dtSec * 12); // smooth network jitter
      mesh.position.lerp(target, k);
      mesh.scale.y += (targetH - mesh.scale.y) * k;
    },
  };
}
