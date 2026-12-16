// venue-math.js — pure math for QR-marker pose estimation and venue alignment.
// No dependencies, so it runs in browsers and in Node (for tests).
// 4x4 matrices are column-major arrays of 16 numbers (same layout as THREE.Matrix4.elements).
//
// Conventions
//   Venue frame : metres, y up, floor at y = 0.
//   QR frame    : origin at the QR centre, x to the QR's right, y up along the QR, z out of the QR face (toward a viewer).
//   Camera      : three.js convention (looks down -z, y up). OpenCV (x right, y down, z forward) is used only inside the solver.

export function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Homography (row-major 3x3, h33 = 1) mapping plane points [X,Y] to image points [u,v]. */
export function homographyFrom4(obj, img) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [X, Y] = obj[i], [u, v] = img[i];
    A.push([X, Y, 1, 0, 0, 0, -u * X, -u * Y]); b.push(u);
    A.push([0, 0, 0, X, Y, 1, -v * X, -v * Y]); b.push(v);
  }
  const h = solveLinear(A, b);
  return h ? [...h, 1] : null;
}

/** Pinhole intrinsics from the horizontal FOV of the camera's LONGER image side. */
export function intrinsicsFromFov(width, height, fovLongSideDeg) {
  const f = (Math.max(width, height) / 2) / Math.tan((fovLongSideDeg * Math.PI) / 360);
  return { fx: f, fy: f, cx: width / 2, cy: height / 2 };
}

/** QR corners in the QR frame, order TL, TR, BR, BL. size = outer edge of the black square, metres. */
export function qrCornersLocal(size) {
  const h = size / 2;
  return [[-h, h], [h, h], [h, -h], [-h, -h]];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const normalize = (a) => scale(a, 1 / (norm(a) || 1));
export const vec = { sub, add, scale, dot, cross, norm, normalize };

export function mat4FromBasis(x, y, z, p) {
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, p[0], p[1], p[2], 1];
}

export function mat4Multiply(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  return o;
}

/** Inverse of a rigid transform (rotation + translation). */
export function mat4InvertRigid(m) {
  const R = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const t = [m[12], m[13], m[14]];
  const x = [R[0], R[3], R[6]], y = [R[1], R[4], R[7]], z = [R[2], R[5], R[8]]; // rows become columns
  const p = [-dot([R[0], R[1], R[2]], t), -dot([R[3], R[4], R[5]], t), -dot([R[6], R[7], R[8]], t)];
  return mat4FromBasis(x, y, z, p);
}

export function applyMat4(m, p, w = 1) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12] * w,
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13] * w,
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14] * w,
  ];
}

/**
 * Camera pose relative to a QR code from its 4 image corners.
 * cornersPx: [[u,v] x4] TL, TR, BR, BL in video-pixel coordinates.
 * Returns { camInQr (mat4, three.js camera convention), distance (m), reprojErrorPx } or null.
 */
export function cameraPoseFromQr(cornersPx, size, K) {
  const local = qrCornersLocal(size);
  const H = homographyFrom4(local, cornersPx);
  if (!H) return null;
  const kinv = (c) => [(c[0] - K.cx * c[2]) / K.fx, (c[1] - K.cy * c[2]) / K.fy, c[2]];
  const a1 = kinv([H[0], H[3], H[6]]);
  const a2 = kinv([H[1], H[4], H[7]]);
  const a3 = kinv([H[2], H[5], H[8]]);
  let l = 2 / (norm(a1) + norm(a2));
  if (a3[2] * l < 0) l = -l; // QR must be in front of the camera
  let r1 = scale(a1, l), r2 = scale(a2, l);
  const t = scale(a3, l);
  // symmetric orthonormalisation of r1, r2
  const s = normalize(add(normalize(r1), normalize(r2)));
  const d = normalize(sub(normalize(r1), normalize(r2)));
  r1 = normalize(add(s, d)); r2 = normalize(sub(s, d));
  const r3 = cross(r1, r2);
  if (r3[2] > 0) return null; // QR facing away from the camera
  // reprojection error with the orthonormal pose
  let err = 0;
  for (let i = 0; i < 4; i++) {
    const [X, Y] = local[i];
    const pc = add(add(scale(r1, X), scale(r2, Y)), t);
    const u = K.fx * pc[0] / pc[2] + K.cx, v = K.fy * pc[1] / pc[2] + K.cy;
    err += Math.hypot(u - cornersPx[i][0], v - cornersPx[i][1]);
  }
  const qrToCv = mat4FromBasis(r1, r2, r3, t);       // QR frame -> OpenCV camera
  const cvInQr = mat4InvertRigid(qrToCv);            // OpenCV camera pose in QR frame
  // OpenCV camera axes -> three.js camera axes: flip y and z
  const camInQr = cvInQr.slice();
  for (let i = 4; i < 12; i++) camInQr[i] = -camInQr[i];
  return { camInQr, distance: norm(t), reprojErrorPx: err / 4 };
}

/** Pose of a QR in the venue frame. qr = { center:[x,y,z], normal:[x,y,z], up?:[x,y,z] } */
export function qrWorldMatrix(qr) {
  const n = normalize(qr.normal);
  let up = qr.up ? normalize(qr.up) : [0, 1, 0];
  if (Math.abs(dot(up, n)) > 0.95) up = [0, 0, -1]; // floor/ceiling QR without an explicit up
  const right = normalize(cross(up, n));
  up = cross(n, right);
  return mat4FromBasis(right, up, n, qr.center);
}

/**
 * Rigid transform (rotation about y + horizontal translation) taking frame A to frame B,
 * from two point pairs. a1,a2 in frame A; b1,b2 the same physical points in frame B. Heights are ignored
 * (both frames must share the floor as y = 0, e.g. WebXR 'local-floor').
 */
export function yawAlign(a1, a2, b1, b2) {
  const da = [a2[0] - a1[0], a2[2] - a1[2]];
  const db = [b2[0] - b1[0], b2[2] - b1[2]];
  const th = Math.atan2(db[0], db[1]) - Math.atan2(da[0], da[1]);
  const c = Math.cos(th), s = Math.sin(th);
  const rot = (p) => [c * p[0] + s * p[2], p[1], -s * p[0] + c * p[2]];
  const ra1 = rot(a1), ra2 = rot(a2);
  const tx = ((b1[0] - ra1[0]) + (b2[0] - ra2[0])) / 2;
  const tz = ((b1[2] - ra1[2]) + (b2[2] - ra2[2])) / 2;
  return mat4FromBasis([c, 0, -s], [0, 1, 0], [s, 0, c], [tx, 0, tz]);
}

/** Project a world point with a three.js-convention camera pose (for tests and debug). */
export function projectPoint(camWorld, K, p) {
  const pc = applyMat4(mat4InvertRigid(camWorld), p);
  const x = pc[0], y = -pc[1], z = -pc[2];
  return [K.fx * x / z + K.cx, K.fy * y / z + K.cy];
}
