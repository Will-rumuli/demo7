/* ============================================================
 * game.rl-core.js —— 写实环境基础层（全部程序化，零外部资源）
 *   Soup      几何“汤”：面/管/盒，顶点色 + 米制 UV + 任意附加顶点属性
 *   tile      纯数学生成的贴图（颜色 / 法线），不经过 Canvas
 *   wind      阵风锋面风场：每隔几秒一道锋面掠过整张地图，
 *             树木 / 草 / 扬尘读同一张锋面表，所以“风来时”整片环境同时响应
 *   place     实例化 / 烘焙合并两种落地方式（真机 WebGL1 走烘焙）
 * ============================================================ */
(function () {
'use strict';
var WIN = GameGlobal, THREE = WIN.THREE, G = WIN.G, TAU = Math.PI * 2;
var RL = G.RL = {};
RL.CL = G.CLAMP; RL.SS = G.SS;

/* ---------- 随机 / 哈希 / 向量 ---------- */
RL.gauss = function (r) { return (r() + r() + r() + r() - 2) * 1.7320508; };   // 近似标准正态
RL.ih = function (x, y, s) {                                                    // 整数格点哈希
  var h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul((s | 0) + 1013904223, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
RL.vn = function (x, y, s) {
  var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  var a = RL.ih(xi, yi, s), b = RL.ih(xi + 1, yi, s), c = RL.ih(xi, yi + 1, s), d = RL.ih(xi + 1, yi + 1, s);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
};
RL.fbm = function (x, y, oct, s) {
  var a = 0.5, f = 1, sum = 0, n = 0, i;
  for (i = 0; i < oct; i++) { sum += a * RL.vn(x * f, y * f, s + i * 31); n += a; a *= 0.5; f *= 2.03; }
  return sum / n;
};
RL.nrm = function (a) { var l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
RL.cross = function (a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; };
RL.dot = function (a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
RL.add = function (a, b, k) { return [a[0] + b[0] * (k || 1), a[1] + b[1] * (k || 1), a[2] + b[2] * (k || 1)]; };
RL.lerp3 = function (a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; };
RL.rot = function (d, ax, a) {                                                   // Rodrigues 旋转
  var c = Math.cos(a), s = Math.sin(a), k = RL.dot(ax, d);
  return [d[0] * c + (ax[1] * d[2] - ax[2] * d[1]) * s + ax[0] * k * (1 - c),
          d[1] * c + (ax[2] * d[0] - ax[0] * d[2]) * s + ax[1] * k * (1 - c),
          d[2] * c + (ax[0] * d[1] - ax[1] * d[0]) * s + ax[2] * k * (1 - c)];
};
// 与 tg 垂直的方向：a 为绕轴角，phi = 0 水平侧面，pi/2 朝上
RL.dirAround = function (tg, a, phi) {
  var e1 = RL.cross(tg, [0, 1, 0]), l = Math.hypot(e1[0], e1[1], e1[2]);
  e1 = l < 0.2 ? RL.nrm(RL.cross(tg, [1, 0, 0])) : [e1[0] / l, e1[1] / l, e1[2] / l];
  var e2 = RL.cross(e1, tg), ca = Math.cos(a), sa = Math.sin(a), cp = Math.cos(phi) * sa, sp = Math.sin(phi) * sa;
  return RL.nrm([tg[0] * ca + e1[0] * cp + e2[0] * sp, tg[1] * ca + e1[1] * cp + e2[1] * sp, tg[2] * ca + e1[2] * cp + e2[2] * sp]);
};

/* ---------- 几何汤 ---------- */
// xa = { 属性名: 分量数 }：附加顶点属性；v()/quad() 的 ex 参数按此顺序给值
function Soup(xa) {
  this.p = []; this.n = []; this.uv = []; this.c = []; this.ix = [];
  this.xa = xa || null; this.xnames = xa ? Object.keys(xa) : []; this.xd = {};
  if (xa) for (var k in xa) this.xd[k] = [];
}
RL.Soup = Soup;
Soup.prototype.v = function (x, y, z, nx, ny, nz, u, w, r, g, b, ex) {
  var i = this.p.length / 3;
  this.p.push(x, y, z); this.n.push(nx, ny, nz); this.uv.push(u, w); this.c.push(r, g, b);
  if (this.xa) for (var k = 0; k < this.xnames.length; k++) {
    var s = this.xa[this.xnames[k]];
    for (var j = 0; j < s; j++) this.xd[this.xnames[k]].push(ex ? ex[k * s + j] : 0);
  }
  return i;
};
// 四边形 A B C D（从正面看逆时针）。N 为法线（null 则算出）；uv4 = [[u,v]×4]；ex4 = 附加属性 ×4
Soup.prototype.quad = function (A, B, C, D, N, col, uv4, ex4) {
  if (!N) N = RL.nrm(RL.cross([B[0] - A[0], B[1] - A[1], B[2] - A[2]], [C[0] - A[0], C[1] - A[1], C[2] - A[2]]));
  var Q = [A, B, C, D], id = [], i;
  for (i = 0; i < 4; i++) id.push(this.v(Q[i][0], Q[i][1], Q[i][2], N[0], N[1], N[2], uv4[i][0], uv4[i][1], col[0], col[1], col[2], ex4 ? ex4[i] : null));
  this.ix.push(id[0], id[1], id[2], id[0], id[2], id[3]);
};
Soup.prototype.tri = function (A, B, C, N, col, uv3, ex3) {
  if (!N) N = RL.nrm(RL.cross([B[0] - A[0], B[1] - A[1], B[2] - A[2]], [C[0] - A[0], C[1] - A[1], C[2] - A[2]]));
  var Q = [A, B, C], id = [], i;
  for (i = 0; i < 3; i++) id.push(this.v(Q[i][0], Q[i][1], Q[i][2], N[0], N[1], N[2], uv3[i][0], uv3[i][1], col[0], col[1], col[2], ex3 ? ex3[i] : null));
  this.ix.push(id[0], id[1], id[2]);
};
// 平行四边形面 p0 + eu·a + ev·b（面向 eu×ev），maxEdge 为最大细分边长（米）
Soup.prototype.face = function (p0, eu, ev, N, col, uvFn, exFn, maxEdge) {
  var lu = Math.hypot(eu[0], eu[1], eu[2]), lv = Math.hypot(ev[0], ev[1], ev[2]);
  var nu = Math.max(1, Math.ceil(lu / (maxEdge || 1e9))), nv = Math.max(1, Math.ceil(lv / (maxEdge || 1e9))), a, b, P, U, E, k;
  for (var j = 0; j < nv; j++) for (var i = 0; i < nu; i++) {
    P = []; U = []; E = [];
    for (k = 0; k < 4; k++) {
      a = (i + (k & 1)) / nu; b = (j + (k >> 1)) / nv;
      P.push([p0[0] + eu[0] * a + ev[0] * b, p0[1] + eu[1] * a + ev[1] * b, p0[2] + eu[2] * a + ev[2] * b]);
      U.push(uvFn ? uvFn(a * lu, b * lv, P[k]) : [a * lu, b * lv]);
      if (exFn) E.push(exFn(a, b, k));
    }
    this.quad(P[0], P[1], P[3], P[2], N, col, [U[0], U[1], U[3], U[2]], exFn ? [E[0], E[1], E[3], E[2]] : null);
  }
};
// 轴对齐盒。o.uv = 'm'：四个侧面 u = 沿面距离(m)、v = 世界 y；顶/底 u = x、v = z。
// o.ex(face) -> 该面的附加属性；o.skip = [面序号]；面顺序 +x -x +z -z +y -y
var BOXF = [
  { N: [1, 0, 0], o: [1, -1, 1], eu: [0, 0, -1], k: 1.00 }, { N: [-1, 0, 0], o: [-1, -1, -1], eu: [0, 0, 1], k: 0.93 },
  { N: [0, 0, 1], o: [-1, -1, 1], eu: [1, 0, 0], k: 0.98 }, { N: [0, 0, -1], o: [1, -1, -1], eu: [-1, 0, 0], k: 0.90 },
  { N: [0, 1, 0], o: [-1, 1, 1], eu: [1, 0, 0], ev: [0, 0, -1], k: 1.03 }, { N: [0, -1, 0], o: [-1, -1, -1], eu: [1, 0, 0], ev: [0, 0, 1], k: 0.70 }
];
Soup.prototype.box = function (cx, cy, cz, w, h, d, col, o) {
  o = o || {};
  var hw = w / 2, hh = h / 2, hd = d / 2, self = this, f;
  for (f = 0; f < 6; f++) {
    if (o.skip && o.skip.indexOf(f) >= 0) continue;
    var F = BOXF[f], top = F.N[1] !== 0;
    var eu = top ? [F.eu[0] * w, 0, F.eu[2] * d] : [F.eu[0] * d, 0, F.eu[2] * w];
    var ev = top ? [F.ev[0] * d, 0, F.ev[2] * d] : [0, h, 0];
    if (f === 0 || f === 1) { eu = [0, 0, F.eu[2] * d]; }
    if (f === 2 || f === 3) { eu = [F.eu[0] * w, 0, 0]; }
    var p0 = [cx + F.o[0] * hw, cy + F.o[1] * hh, cz + F.o[2] * hd];
    var cc = [col[0] * F.k, col[1] * F.k, col[2] * F.k];
    var ex = o.ex ? o.ex(f, F) : null, exFn = ex ? function () { return ex; } : null;
    this.face(p0, eu, ev, F.N, cc, o.uv === 'm' ? function (a, b, P) { return top ? [P[0], P[2]] : [a, P[1]]; }
      : (o.uv === 'w' ? function (a, b, P) { return [P[0], top ? P[1] : P[2]]; } : null), exFn, o.maxEdge);
  }
  return this;
};
// 竖直圆柱 / 锥台
Soup.prototype.cyl = function (cx, cy, cz, rt, rb, h, seg, col, capTop, capBot) {
  var i, a0, a1, y0 = cy - h / 2, y1 = cy + h / 2, sl = Math.hypot(h, rb - rt) || 1, ny = (rb - rt) / sl, nr = h / sl, circ = TAU * Math.max(rt, rb);
  for (i = 0; i < seg; i++) {
    a0 = i / seg * TAU; a1 = (i + 1) / seg * TAU;
    var c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    var id = [
      this.v(cx + c0 * rb, y0, cz + s0 * rb, c0 * nr, ny, s0 * nr, i / seg * circ, 0, col[0], col[1], col[2], null),
      this.v(cx + c1 * rb, y0, cz + s1 * rb, c1 * nr, ny, s1 * nr, (i + 1) / seg * circ, 0, col[0], col[1], col[2], null),
      this.v(cx + c1 * rt, y1, cz + s1 * rt, c1 * nr, ny, s1 * nr, (i + 1) / seg * circ, h, col[0], col[1], col[2], null),
      this.v(cx + c0 * rt, y1, cz + s0 * rt, c0 * nr, ny, s0 * nr, i / seg * circ, h, col[0], col[1], col[2], null)];
    this.ix.push(id[0], id[1], id[2], id[0], id[2], id[3]);
  }
  if (capTop && rt > 0) for (i = 0; i < seg; i++) {
    a0 = i / seg * TAU; a1 = (i + 1) / seg * TAU;
    this.tri([cx, y1, cz], [cx + Math.cos(a1) * rt, y1, cz + Math.sin(a1) * rt], [cx + Math.cos(a0) * rt, y1, cz + Math.sin(a0) * rt], [0, 1, 0], col, [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]]);
  }
  if (capBot && rb > 0) for (i = 0; i < seg; i++) {
    a0 = i / seg * TAU; a1 = (i + 1) / seg * TAU;
    this.tri([cx, y0, cz], [cx + Math.cos(a0) * rb, y0, cz + Math.sin(a0) * rb], [cx + Math.cos(a1) * rb, y0, cz + Math.sin(a1) * rb], [0, -1, 0], col, [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]]);
  }
  return this;
};
// 沿折线的锥管（平行传输标架）。colFn(i, t) -> [r,g,b]；exFn(i, j, t, ang) -> 附加属性
Soup.prototype.tube = function (pts, rads, sides, colFn, exFn, capEnd) {
  var m = pts.length, i, j, T, Nn, B, vl = 0, W = sides + 1;
  T = RL.nrm([pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]]);
  Nn = RL.nrm(RL.cross(T, Math.abs(T[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
  for (i = 0; i < m; i++) {
    T = RL.nrm([pts[Math.min(m - 1, i + 1)][0] - pts[Math.max(0, i - 1)][0], pts[Math.min(m - 1, i + 1)][1] - pts[Math.max(0, i - 1)][1], pts[Math.min(m - 1, i + 1)][2] - pts[Math.max(0, i - 1)][2]]);
    var d = RL.dot(Nn, T); Nn = RL.nrm([Nn[0] - T[0] * d, Nn[1] - T[1] * d, Nn[2] - T[2] * d]);
    B = RL.cross(T, Nn);
    var P = pts[i], r = rads[i], t = i / (m - 1);
    if (i) vl += Math.hypot(P[0] - pts[i - 1][0], P[1] - pts[i - 1][1], P[2] - pts[i - 1][2]);
    for (j = 0; j <= sides; j++) {
      var a = j / sides * TAU, cs = Math.cos(a), sn = Math.sin(a), nx = cs * Nn[0] + sn * B[0], ny = cs * Nn[1] + sn * B[1], nz = cs * Nn[2] + sn * B[2], col = colFn(i, t, a);
      this.v(P[0] + nx * r, P[1] + ny * r, P[2] + nz * r, nx, ny, nz, j / sides * TAU * r, vl, col[0], col[1], col[2], exFn ? exFn(i, j, t, a) : null);
    }
  }
  var base = this.p.length / 3 - m * W;
  for (i = 0; i < m - 1; i++) for (j = 0; j < sides; j++) {
    var a0 = base + i * W + j, b0 = a0 + W;
    this.ix.push(a0, a0 + 1, b0, b0, a0 + 1, b0 + 1);
  }
  if (capEnd) {
    var e = pts[m - 1], re = rads[m - 1], tc = colFn(m - 1, 1, 0);
    for (j = 0; j < sides; j++) {
      var aa = j / sides * TAU, ab = (j + 1) / sides * TAU;
      this.tri([e[0], e[1], e[2]], [e[0] + Math.cos(aa) * re, e[1], e[2] + Math.sin(aa) * re], [e[0] + Math.cos(ab) * re, e[1], e[2] + Math.sin(ab) * re], T, tc, [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]]);
    }
  }
  return this;
};
Soup.prototype.move = function (dx, dy, dz) {
  for (var i = 0; i < this.p.length; i += 3) { this.p[i] += dx; this.p[i + 1] += dy; this.p[i + 2] += dz; }
  for (var k in this.xd) if (this.xa[k] === 4) { var A = this.xd[k]; for (var j = 0; j < A.length; j += 4) { A[j] += dx; A[j + 1] += dy; A[j + 2] += dz; } }
  return this;
};
Soup.prototype.rotY = function (a) {
  var c = Math.cos(a), s = Math.sin(a), i, t, k, A;
  for (i = 0; i < this.p.length; i += 3) { t = this.p[i]; this.p[i] = t * c + this.p[i + 2] * s; this.p[i + 2] = -t * s + this.p[i + 2] * c; }
  for (i = 0; i < this.n.length; i += 3) { t = this.n[i]; this.n[i] = t * c + this.n[i + 2] * s; this.n[i + 2] = -t * s + this.n[i + 2] * c; }
  for (k in this.xd) if (this.xa[k] === 3 || this.xa[k] === 4) { A = this.xd[k]; for (i = 0; i < A.length; i += this.xa[k]) { t = A[i]; A[i] = t * c + A[i + 2] * s; A[i + 2] = -t * s + A[i + 2] * c; } }
  return this;
};
Soup.prototype.scale = function (s, sy) {
  sy = sy || s;
  var i, k, A;
  for (i = 0; i < this.p.length; i += 3) { this.p[i] *= s; this.p[i + 1] *= sy; this.p[i + 2] *= s; }
  for (k in this.xd) {                                   // 附加属性：枢轴坐标 / 长度 / 标量 同步缩放，方向类不动
    A = this.xd[k];
    if (this.xa[k] === 4) for (i = 0; i < A.length; i += 4) { A[i] *= s; A[i + 1] *= sy; A[i + 2] *= s; A[i + 3] *= s; }
    else if (this.xa[k] === 1) for (i = 0; i < A.length; i++) A[i] *= s;
  }
  return this;
};
// 归一化为“单位高”：顶端到 y=1（底部埋入 -0.02），横向居中
Soup.prototype.unit = function () {
  var i, mn = 1e9, mx = -1e9, cx = 0, cz = 0, n = this.p.length / 3;
  for (i = 0; i < this.p.length; i += 3) { if (this.p[i + 1] < mn) mn = this.p[i + 1]; if (this.p[i + 1] > mx) mx = this.p[i + 1]; cx += this.p[i]; cz += this.p[i + 2]; }
  this.move(-cx / n, -mn - 0.02, -cz / n);
  return this.scale(1.02 / (mx - mn));
};
Soup.prototype.geo = function (meta) {
  var g = new THREE.BufferGeometry(), k;
  g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
  for (k in this.xd) g.setAttribute(k, new THREE.Float32BufferAttribute(this.xd[k], this.xa[k]));
  g.setIndex(this.p.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.ix, 1) : new THREE.Uint16BufferAttribute(this.ix, 1));
  g.userData.rl = this.xa; g.userData.rlMeta = meta || null;
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
};
Soup.prototype.merge = function (other) {
  var base = this.p.length / 3, k, i;
  for (i = 0; i < other.p.length; i++) this.p.push(other.p[i]);
  for (i = 0; i < other.n.length; i++) this.n.push(other.n[i]);
  for (i = 0; i < other.uv.length; i++) this.uv.push(other.uv[i]);
  for (i = 0; i < other.c.length; i++) this.c.push(other.c[i]);
  var names = {}, selfN = base, cnt = other.p.length / 3;
  for (k in this.xa) names[k] = this.xa[k];
  for (k in other.xa) names[k] = other.xa[k];
  for (k in names) {                                 // 附加属性取并集，缺失的一方补 0
    var sz = names[k], src = other.xd[k];
    if (!this.xd[k]) { this.xd[k] = []; this.xa[k] = sz; for (i = 0; i < selfN * sz; i++) this.xd[k].push(0); }
    for (i = 0; i < cnt * sz; i++) this.xd[k].push(src ? src[i] : 0);
  }
  this.xnames = Object.keys(this.xa);
  for (i = 0; i < other.ix.length; i++) this.ix.push(other.ix[i] + base);
  return this;
};
RL.merge = function (soups) { var out = soups[0]; for (var i = 1; i < soups.length; i++) out.merge(soups[i]); return out; };

/* ---------- 纯数学贴图 ---------- */
RL._texCache = {};
RL.dataTex = function (d, w, h, srgb, repeat) {
  var t = new THREE.DataTexture(d, w, h, THREE.RGBAFormat);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.anisotropy = 4;
  if (srgb) t.encoding = THREE.sRGBEncoding;
  t.needsUpdate = true;
  return t;
};
// fn(x, y, u, v) -> [r,g,b,a]（0..255）
RL.tile = function (id, size, fn, srgb) {
  if (RL._texCache[id]) return RL._texCache[id];
  var d = new Uint8Array(size * size * 4), x, y, c;
  for (y = 0; y < size; y++) for (x = 0; x < size; x++) {
    c = fn(x, y, x / size, y / size);
    var i = (y * size + x) * 4;
    d[i] = RL.CL(c[0], 0, 255); d[i + 1] = RL.CL(c[1], 0, 255); d[i + 2] = RL.CL(c[2], 0, 255); d[i + 3] = RL.CL(c.length > 3 ? c[3] : 255, 0, 255);
  }
  return (RL._texCache[id] = RL.dataTex(d, size, size, srgb, true));
};
// 高度场 -> 切线空间法线贴图（周期边界）。hfn(u,v) -> 0..1，k 强度
RL.normalTile = function (id, size, hfn, k) {
  if (RL._texCache[id]) return RL._texCache[id];
  var H = new Float32Array(size * size), x, y, d = new Uint8Array(size * size * 4);
  for (y = 0; y < size; y++) for (x = 0; x < size; x++) H[y * size + x] = hfn(x / size, y / size);
  for (y = 0; y < size; y++) for (x = 0; x < size; x++) {
    var hx = H[y * size + (x + 1) % size] - H[y * size + (x - 1 + size) % size], hy = H[((y + 1) % size) * size + x] - H[((y - 1 + size) % size) * size + x];
    var nx = -hx * k * size / 2, ny = -hy * k * size / 2, il = 1 / Math.hypot(nx, ny, 1), i = (y * size + x) * 4;
    d[i] = (nx * il * 0.5 + 0.5) * 255; d[i + 1] = (ny * il * 0.5 + 0.5) * 255; d[i + 2] = (il * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  return (RL._texCache[id] = RL.dataTex(d, size, size, false, true));
};

/* ---------- 通用 GLSL（GLSL ES 1.00 兼容：不用 transpose / inverse） ---------- */
RL.GLSL_HASH = [
  'float rHash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }',
  'float rNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(rHash(i), rHash(i + vec2(1.0, 0.0)), f.x), mix(rHash(i + vec2(0.0, 1.0)), rHash(i + vec2(1.0, 1.0)), f.x), f.y); }',
  'float rFbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * rNoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.1; a *= 0.5; } return s; }',
  'mat3 rlT(mat3 m){ return mat3(m[0].x, m[1].x, m[2].x, m[0].y, m[1].y, m[2].y, m[0].z, m[1].z, m[2].z); }'
].join('\n');
// 细胞噪声（骨料 / 碎石）：x = 最近点距离，y = 该点哈希
RL.GLSL_CELL = [
  'vec2 rCell(vec2 p){ vec2 i = floor(p), f = fract(p); float best = 8.0, h = 0.0;',
  '  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ vec2 g = vec2(float(x), float(y));',
  '    vec2 o = vec2(rHash(i + g), rHash(i + g + 17.3)); float d = length(g + o - f); if (d < best){ best = d; h = rHash(i + g + 3.7); } }',
  '  return vec2(best, h); }'
].join('\n');

/* ---------- 风场：阵风锋面 ---------- */
// 每道锋面是一条沿 heading 推进的平面波前，到达 (x,z) 的时刻 = t0 + dot(xz, h) / speed。
// 过境后 0.45s 内迅速拉起、约 3s 内衰减 —— 一阵风从地图一头刮到另一头。
var wind = RL.wind = {
  dir: [0.86, 0.51], period: 6.5, next: 0, list: [],
  U: {
    uTime: { value: 0 },
    uG: { value: [new THREE.Vector4(0.86, 0.51, 1e9, 30), new THREE.Vector4(0.86, 0.51, 1e9, 30), new THREE.Vector4(0.86, 0.51, 1e9, 30)] }
  },
  tick: function (now) {
    this.U.uTime.value = now;
    if (this.next === 0) this.next = now + 2.5;
    while (now > this.next) {
      var a = Math.atan2(this.dir[1], this.dir[0]) + (Math.random() - 0.5) * 0.9, sp = 14 + Math.random() * 12;
      this.list.push({ t: now + 0.01, hx: Math.cos(a), hz: Math.sin(a), sp: sp, A: 0.7 + Math.random() * 0.8 });
      this.next = now + this.period * (0.7 + Math.random() * 0.7);
    }
    for (var i = this.list.length - 1; i >= 0; i--) if (now - this.list[i].t > 30) this.list.splice(i, 1);
    var G4 = this.U.uG.value;
    for (var k = 0; k < 3; k++) {
      var F = this.list[this.list.length - 1 - k];
      if (F) G4[k].set(F.hx, F.hz, F.t, F.sp); else G4[k].set(this.dir[0], this.dir[1], 1e9, 30);
    }
  },
  // (x,z) 处当前阵风强度 0..1.5（CPU 侧，粒子用）
  gustAt: function (x, z, now) {
    var g = 0;
    for (var i = 0; i < this.list.length; i++) {
      var F = this.list[i], tau = now - F.t - (x * F.hx + z * F.hz) / F.sp;
      if (tau > 0) g += F.A * (1 - Math.exp(-tau / 0.45)) * Math.exp(-tau / 3.2);
    }
    return Math.min(g, 1.5);
  }
};
RL.windGLSL = [
  'uniform float uTime; uniform vec4 uG[3];',
  'float rGust(vec2 xz){ float g = 0.0;',
  '  for (int i = 0; i < 3; i++){ vec4 f = uG[i]; float tau = uTime - f.z - dot(xz, f.xy) / f.w; if (tau > 0.0) g += (1.0 - exp(-tau / 0.45)) * exp(-tau / 3.2); }',
  '  return min(g, 1.5); }'
].join('\n');
// 风摆顶点补丁：几何需带 aW1 / aW2（枢轴 xyz + 枝长）。amp = 单位摆幅（米 / 米枝长）。
// 枢轴与顶点先变换到世界空间求偏移，再转回物体空间叠加到 transformed，
// 雾 / 阴影坐标 / 包围盒全部沿用 three 原有流程，实例化与烘焙合并共用同一份着色器。
RL.windPatch = function (sh, amp, rate) {
  sh.uniforms.uTime = wind.U.uTime; sh.uniforms.uG = wind.U.uG;
  var W = wind.dir;
  sh.vertexShader = 'attribute vec4 aW1; attribute vec4 aW2;\n' + sh.vertexShader
    .replace('#include <common>', '#include <common>\n' + RL.windGLSL + '\n' + RL.GLSL_HASH)
    .replace('#include <begin_vertex>', [
      '#include <begin_vertex>',
      '{ vec4 wp = vec4(transformed, 1.0); vec4 pa = vec4(aW1.xyz, 1.0); vec4 pb = vec4(aW2.xyz, 1.0);',
      '#ifdef USE_INSTANCING', 'wp = instanceMatrix * wp; pa = instanceMatrix * pa; pb = instanceMatrix * pb;', '#endif',
      'wp = modelMatrix * wp; pa = modelMatrix * pa; pb = modelMatrix * pb;',
      'vec3 wd = vec3(' + W[0].toFixed(4) + ', 0.0, ' + W[1].toFixed(4) + '), sd = vec3(-wd.z, 0.0, wd.x);',
      'float g = rGust(wp.xz);',
      'float w1 = clamp(distance(wp.xyz, pa.xyz) / max(aW1.w, 0.01), 0.0, 1.35); w1 *= sqrt(w1);',
      'float ph1 = rHash(pa.xz * 3.7 + pa.y) * 6.2832, k1 = 0.75 + 0.5 * rHash(pa.zy * 5.1 + pa.x);',
      'float t1 = uTime * ' + rate.toFixed(3) + ' * k1 + ph1;',
      'float s1 = sin(t1) + 0.35 * sin(t1 * 2.13 + ph1 * 1.7), s2 = cos(t1 * 0.87 + ph1 * 2.3), s3 = sin(t1 * 1.31 + ph1 * 0.6);',
      'vec3 off = (aW1.w * w1 * ' + amp.toFixed(4) + ') * ((0.25 + g) * (wd * (0.8 + 0.45 * s1) + sd * (0.4 * s2)) + vec3(0.0, (0.1 + 0.3 * g) * s3 - 0.25 * g, 0.0));',
      'float w2 = clamp(distance(wp.xyz, pb.xyz) / max(aW2.w, 0.01), 0.0, 1.35); w2 *= sqrt(w2);',
      'float ph2 = rHash(pb.xz * 2.3 + pb.y * 1.7) * 6.2832, t2 = uTime * ' + (rate * 0.47).toFixed(3) + ' + ph2;',
      'off += (aW2.w * w2 * ' + (amp * 2.2).toFixed(4) + ') * ((0.2 + 0.6 * g) * (wd * (0.7 + 0.5 * sin(t2)) + sd * 0.5 * cos(t2 * 0.73)) - vec3(0.0, 0.3 * g, 0.0));',
      '#ifdef USE_INSTANCING', 'mat3 wm = mat3(modelMatrix) * mat3(instanceMatrix);', '#else', 'mat3 wm = mat3(modelMatrix);', '#endif',
      'vec3 invS = vec3(dot(wm[0], wm[0]), dot(wm[1], wm[1]), dot(wm[2], wm[2]));',
      'transformed += (rlT(wm) * off) / invS; }'
    ].join('\n'));
};
RL.windMat = function (mat, amp, rate, key) {
  var prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey, hasPrev = prev && prev !== THREE.Material.prototype.onBeforeCompile;
  mat.onBeforeCompile = function (sh) { if (hasPrev) prev(sh); RL.windPatch(sh, amp, rate); };
  mat.customProgramCacheKey = function () { return 'rl-w' + amp + '-' + rate + '-' + key + '-' + (hasPrev ? prevKey.call(mat) : ''); };
  return mat;
};
// 叶片颤振：aFl = 颤振方向，aLeaf.w = 幅度，aLeaf.z = 相位/频率种子。物体空间内的小幅高频抖动。
// 必须在 RL.windPatch 之后调用（复用其声明的 uTime），颤振先于风偏移叠加到 transformed。
RL.flutterPatch = function (sh) {
  sh.vertexShader = 'attribute vec3 aFl;\n' + sh.vertexShader.replace('#include <begin_vertex>', [
    '#include <begin_vertex>',
    '{ float ph = aLeaf.z * 6.2832;',
    '  float fA = aLeaf.w * (0.16 + 0.84 * (0.5 + 0.5 * sin(uTime * 0.7 + dot(transformed.xz, vec2(0.05, 0.04)) + ph * 0.3)));',
    '  transformed += aFl * fA * (0.09 * sin(uTime * (6.5 + 4.0 * aLeaf.z) + ph) + 0.045 * sin(uTime * (15.0 + 7.0 * aLeaf.z) + ph * 2.7)); }'
  ].join('\n'));
};
RL.flutterMat = function (mat, key) {
  var prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey, hasPrev = prev && prev !== THREE.Material.prototype.onBeforeCompile;
  mat.onBeforeCompile = function (sh) { if (hasPrev) prev(sh); RL.flutterPatch(sh); };
  mat.customProgramCacheKey = function () { return 'rl-fl-' + key + '-' + (hasPrev ? prevKey.call(mat) : ''); };
  return mat;
};

/* ---------- 落地：实例化 / 烘焙合并 ---------- */
// 附加属性的变换语义：'p' 点（随矩阵），'n' 方向（只旋转），'s' 标量（乘高度缩放）
RL.xKind = { aW1: 'p', aW2: 'p', aFl: 'n', aH: 's' };
RL.bake = function (geo, list) {
  var pA = geo.attributes.position, nA = geo.attributes.normal, uA = geo.attributes.uv, cA = geo.attributes.color;
  var vc = pA.count, cnt = list.length, names = geo.userData.rl ? Object.keys(geo.userData.rl) : [], XA = {};
  for (var q = 0; q < names.length; q++) XA[names[q]] = geo.attributes[names[q]];
  var out = new Soup(geo.userData.rl || null);
  var m = new THREE.Matrix4(), q4 = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3();
  var nm = new THREE.Matrix3(), me, ne, col;
  var P = pA.array, NN = nA.array, UU = uA.array, CC = cA.array, I = geo.index.array;
  var fs = 1, ex = [], k, j, hasC, cr = 1, cg = 1, cb = 1;
  for (var t = 0; t < cnt; t++) {
    var L = list[t], sx = L[4] == null ? 1 : L[4], sy = L[5] == null ? 1 : L[5], sz = L[6] == null ? 1 : L[6];
    e.set(0, L[3] || 0, 0); q4.setFromEuler(e); v.set(L[0], L[1], L[2]); s.set(sx, sy, sz);
    m.compose(v, q4, s); nm.getNormalMatrix(m); me = m.elements; ne = nm.elements;
    fs = Math.cbrt(Math.abs(sx * sy * sz) || 1);
    hasC = L[7] != null;
    if (hasC) { col = L[7].isColor ? L[7] : new THREE.Color(L[7]); cr = col.r; cg = col.g; cb = col.b; } else { cr = cg = cb = 1; }
    var base = out.p.length / 3, tx, ty, tz, il;
    for (var i = 0; i < vc; i++) {
      var x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      var nx = NN[i * 3], ny = NN[i * 3 + 1], nz = NN[i * 3 + 2];
      tx = ne[0] * nx + ne[3] * ny + ne[6] * nz; ty = ne[1] * nx + ne[4] * ny + ne[7] * nz; tz = ne[2] * nx + ne[5] * ny + ne[8] * nz;
      il = 1 / (Math.sqrt(tx * tx + ty * ty + tz * tz) || 1);
      ex.length = 0;
      for (k = 0; k < names.length; k++) {
        var A = XA[names[k]], sz2 = A.itemSize, kind = RL.xKind[names[k]];
        if (kind === 'p') {
          var ax = A.array[i * sz2], ay = A.array[i * sz2 + 1], az = A.array[i * sz2 + 2];
          ex.push(me[0] * ax + me[4] * ay + me[8] * az + me[12], me[1] * ax + me[5] * ay + me[9] * az + me[13], me[2] * ax + me[6] * ay + me[10] * az + me[14], A.array[i * sz2 + 3] * fs);
        } else if (kind === 'n') {
          var bx = A.array[i * sz2], by = A.array[i * sz2 + 1], bz = A.array[i * sz2 + 2];
          var cx2 = ne[0] * bx + ne[3] * by + ne[6] * bz, cy2 = ne[1] * bx + ne[4] * by + ne[7] * bz, cz2 = ne[2] * bx + ne[5] * by + ne[8] * bz;
          var il2 = 1 / (Math.hypot(cx2, cy2, cz2) || 1);
          ex.push(cx2 * il2, cy2 * il2, cz2 * il2);
        } else ex.push(A.array[i * sz2] * sy);
      }
      out.v(me[0] * x + me[4] * y + me[8] * z + me[12], me[1] * x + me[5] * y + me[9] * z + me[13], me[2] * x + me[6] * y + me[10] * z + me[14],
            tx * il, ty * il, tz * il, UU[i * 2], UU[i * 2 + 1], CC[i * 3] * cr, CC[i * 3 + 1] * cg, CC[i * 3 + 2] * cb, ex);
    }
    for (j = 0; j < I.length; j++) out.ix.push(I[j] + base);
  }
  return out.geo(geo.userData.rlMeta);
};
// list = [[x,y,z,yaw,sx,sy,sz,color]]，按 cell 分块（每块独立包围球，便于视锥剔除）
RL.place = function (scene, geo, mat, list, cell, cast) {
  if (!list.length) return [];
  var groups = {}, i, meshes = [], key;
  for (i = 0; i < list.length; i++) { var L = list[i]; key = Math.floor(L[0] / cell) + '_' + Math.floor(L[2] / cell); (groups[key] || (groups[key] = [])).push(L); }
  var keys = Object.keys(groups), k, n, g;
  var m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), ee = new THREE.Euler(), vv = new THREE.Vector3(), ss = new THREE.Vector3(), col = new THREE.Color();
  if (!geo.userData.rlBaseR || WIN.__noInst) { geo.computeBoundingSphere(); geo.userData.rlBaseR = geo.boundingSphere.radius; }
  var msAll = 1;
  for (i = 0; i < list.length; i++) msAll = Math.max(msAll, list[i][4] || 1, list[i][5] || 1, list[i][6] || 1);
  var baseR = geo.userData.rlBaseR;
  if (!WIN.__noInst) geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), cell * 0.75 + baseR * msAll + 2);
  for (k = 0; k < keys.length; k++) {
    g = groups[keys[k]];
    var cx = 0, cy = 0, cz = 0, rr = 0, ms = 0;
    for (n = 0; n < g.length; n++) {
      cx += g[n][0]; cy += g[n][1]; cz += g[n][2];
      ms = Math.max(ms, g[n][4] || 1, g[n][5] || 1, g[n][6] || 1);
      if (g[n][7] != null && !g[n][7].isColor) g[n][7] = new THREE.Color(g[n][7]);
    }
    cx /= g.length; cy /= g.length; cz /= g.length;
    for (n = 0; n < g.length; n++) rr = Math.max(rr, Math.hypot(g[n][0] - cx, g[n][1] - cy, g[n][2] - cz));
    var rad = rr + baseR * ms + 0.5, mesh;
    if (WIN.__noInst) {
      mesh = new THREE.Mesh(RL.bake(geo, g), mat);
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), rad);
      mesh.geometry.boundingSphere = mesh.boundingSphere;      // r147 视锥剔除只看几何包围球
    } else {
      // r147 的 InstancedMesh 剔除同样只看几何包围球：网格放在块中心，实例用相对坐标，
      // 几何包围球按“块半径 + 实例半径”给足，所有块共用一份几何，不复制顶点数据
      var im = new THREE.InstancedMesh(geo, mat, g.length);
      for (n = 0; n < g.length; n++) {
        var L2 = g[n];
        ee.set(0, L2[3] || 0, 0); qq.setFromEuler(ee); vv.set(L2[0] - cx, L2[1] - cy, L2[2] - cz);
        ss.set(L2[4] == null ? 1 : L2[4], L2[5] == null ? 1 : L2[5], L2[6] == null ? 1 : L2[6]);
        m4.compose(vv, qq, ss); im.setMatrixAt(n, m4);
        if (L2[7] != null) im.setColorAt(n, col.copy(L2[7]));
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.position.set(cx, cy, cz); im.updateMatrixWorld();
      mesh = im;
    }
    mesh.castShadow = cast !== false; mesh.receiveShadow = true; mesh.frustumCulled = true;
    scene.add(mesh); meshes.push(mesh);
  }
  return meshes;
};
RL.sphereOf = function (obj) { return obj.boundingSphere; };
})();
