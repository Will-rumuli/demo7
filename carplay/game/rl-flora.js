/* ============================================================
 * game.rl-flora.js —— 程序化植被（全新设计）
 *   树木 = 植物学式生长：树干随机游走 + 根颈膨大，主枝按黄金角方位轮生 / 分叉，
 *          枝径按达·芬奇法则（r父^2.6 = Σ r子^2.6）递减，末级枝条挂“叶簇卡片”。
 *   叶片图集 2048×1024 纯数学逐像素绘制（叶形椭圆 / 针叶线段 / 草叶曲线 / 树皮纹理），按需生成。
 *   着色：卡片法线取“树冠球面法线”→ 整个树冠有柔和的明暗体积；
 *         冠内顶点色压暗做自遮蔽；朝太阳看时叶片透光发亮。
 *   风：树干 → 枝 → 末梢三级绕枢轴摆动（同一道阵风从树梢扫到树冠另一侧）+ 叶片高频颤振。
 *   LOD：近景全几何叶簇 / 中景树干 + 叶团卡片 / 远景整树交叉卡片。
 * ============================================================ */
(function () {
'use strict';
var WIN = GameGlobal, THREE = WIN.THREE, G = WIN.G, TAU = Math.PI * 2;
var RL = G.RL, F = RL.F = {};
var TS = 256, ATW = 2048, ATH = 1024, COLS = 8;

/* ---------- 颜色工具（线性 -> sRGB 字节） ---------- */
function sB(c) { c = Math.max(0, c); return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055); }
function mix3(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
F.sB = sB; F.mix3 = mix3;

/* ---------- 叶片图集 ---------- */
F._data = null; F._tex = null; F._filled = {};
F.atlas = function () {
  if (!F._tex) { F._data = new Uint8Array(ATW * ATH * 4); F._tex = RL.dataTex(F._data, ATW, ATH, true, false); F._tex.anisotropy = 8; }
  return F._tex;
};
// 图集块坐标：[u0, v0, su, sv]（v0 = 行 / 4，行 0 在底部）
F.tileUV = function (i) { return [(i % COLS) / COLS, ((i / COLS) | 0) / 4, 1 / COLS, 0.25]; };
// 叶片四边形用的 UV（内缩 3px 防串色）
F.leafUV = function (i) {
  var t = F.tileUV(i), px = 3 / ATW, py = 3 / ATH;
  return [t[0] + px, t[1] + py, t[0] + t[2] - px, t[1] + t[3] - py];
};
var TILES = {};
var ASP = { 0: 1.45, 1: 1.0, 2: 2.2, 3: 2.2, 7: 1.6 };        // 各叶簇块的长宽比（卡片长度 / 宽度）
F.ensure = function (i) {
  if (F._filled[i]) return;
  F.atlas();
  var ox = (i % COLS) * TS, oy = ((i / COLS) | 0) * TS, D = F._data, x, y, c;
  for (y = 0; y < TS; y++) for (x = 0; x < TS; x++) {
    c = TILES[i](x, y);
    var o = ((oy + y) * ATW + ox + x) * 4;
    D[o] = RL.CL(c[0], 0, 255); D[o + 1] = RL.CL(c[1], 0, 255); D[o + 2] = RL.CL(c[2], 0, 255); D[o + 3] = RL.CL(c[3], 0, 255);
  }
  F._filled[i] = 1; F._tex.needsUpdate = true;
};

// 线段（胶囊）覆盖度，w 为半径（像素）
function cap(px, py, ax, ay, bx, by, w) {
  var vx = bx - ax, vy = by - ay, wx = px - ax, wy = py - ay, t = (wx * vx + wy * vy) / (vx * vx + vy * vy || 1);
  t = t < 0 ? 0 : (t > 1 ? 1 : t);
  var dx = wx - vx * t, dy = wy - vy * t;
  return RL.CL(w - Math.hypot(dx, dy) + 0.5, 0, 1);
}
// 椭圆叶覆盖度：d < 1 在叶内；返回 [覆盖度, 叶轴坐标 x(-1..1)]
function ell(px, py, cx, cy, L, W, ca, sa) {
  var dx = px - cx, dy = py - cy, x = (dx * ca + dy * sa) / L, y = (-dx * sa + dy * ca) / W;
  var d = Math.pow(Math.pow(Math.abs(x), 1.5) + Math.pow(Math.abs(y), 1.5), 1 / 1.5);
  return [RL.CL((1 - d) * W + 0.5, 0, 1), x];
}
// 折线细条覆盖度（草叶等，逐段宽度渐变）：pts = [x,y,...]
function strip(px, py, pts, w0, w1) {
  var n = pts.length / 2 - 1, best = 0, i, t;
  for (i = 0; i < n; i++) {
    var ax = pts[i * 2], ay = pts[i * 2 + 1], bx = pts[i * 2 + 2], by = pts[i * 2 + 3];
    var vx = bx - ax, vy = by - ay, wx = px - ax, wy = py - ay, l2 = vx * vx + vy * vy || 1;
    t = RL.CL((wx * vx + wy * vy) / l2, 0, 1);
    var w = (w0 + (w1 - w0) * (i + t) / n) * 0.5, c = RL.CL(w - Math.hypot(wx - vx * t, wy - vy * t) + 0.5, 0, 1);
    if (c > best) best = c;
  }
  return best;
}
// 浅光栅：颜色按“后画盖前画”合成
function Raster() { this.c = new Float32Array(TS * TS * 3); this.a = new Float32Array(TS * TS); }
Raster.prototype.put = function (x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= TS || y >= TS || a <= 0) return;
  var i = y * TS + x, a0 = this.a[i], k = a0 * (1 - a), oa = a + k;
  this.c[i * 3] = (r * a + this.c[i * 3] * k) / (oa || 1); this.c[i * 3 + 1] = (g * a + this.c[i * 3 + 1] * k) / (oa || 1); this.c[i * 3 + 2] = (b * a + this.c[i * 3 + 2] * k) / (oa || 1);
  this.a[i] = oa;
};
Raster.prototype.out = function (x, y) {
  var i = y * TS + x, a = this.a[i];
  return [sB(this.c[i * 3]), sB(this.c[i * 3 + 1]), sB(this.c[i * 3 + 2]), a < 0.04 ? 0 : a * 255];
};

/* ---- 阔叶叶簇（0 深绿榕树 / 7 亮绿小叶）----
 * 一根主枝（自上而下 = 卡片基部到尖端）+ 三根侧枝，叶互生；每片叶逐像素着色：
 * 卵形轮廓、中脉、V 形折叶受光差、细脉、逐叶色相偏移。绘制在“卡片空间”进行（横 256、纵 256/YK）。 */
function disc(R, x, y, rad, col, yk) {
  var rr = Math.ceil(rad * (yk || 1)), i, j;
  for (j = -rr; j <= rr; j++) for (i = -rr; i <= rr; i++) {
    var c = RL.CL(rad - Math.hypot(i / (yk || 1), j) + 0.5, 0, 1);
    if (c > 0) R.put((x + i / (yk || 1)) | 0, (y + j) | 0, col[0], col[1], col[2], c);
  }
}
// 叶形：t 沿叶轴 0(基)..1(尖)，w 横向 -1..1；返回 [覆盖度, t, w]
function leafShape(px, py, cx, cy, L, W, ca, sa) {
  var dx = px - cx, dy = py - cy, t = (dx * ca + dy * sa) / L, w = (-dx * sa + dy * ca) / W;
  if (t < -0.2 || t > 1.2 || Math.abs(w) > 1.5) return null;
  var hw = Math.pow(Math.sin(Math.PI * Math.pow(RL.CL(t, 0, 1), 0.62)), 0.85);     // 卵形：基部宽、先端尖
  var d = Math.abs(w) / (hw + 1e-4), cov = RL.CL((1 - d) * W * 0.5 + 0.5, 0, 1) * (t > 0 && t < 1 ? 1 : 0);
  return [cov, t, w];
}
function broadSpray(seed, YK, l0, l1, colA, colB, widK, dense) {
  var R = null, CH = 256 / YK;
  return function (x, y) {
    if (R) return R.out(x, y);
    var r = G.rng(seed), leaves = [], i, j, k;
    var tw = function (s) { return [128 + Math.sin(s * 2.4 + seed) * 4 + s * s * (seed % 2 ? 9 : -9), 6 + (CH - 12) * s]; };
    var tg = function (s) { var A = tw(s), B = tw(Math.min(1, s + 0.02)); return Math.atan2(B[1] - A[1], B[0] - A[0]); };
    R = new Raster();
    var twigs = dense ? null : [{ at: 0, dir: tg(0.5), len: CH - 14, n: 24, curve: 0 }, null, null, null];
    if (dense) {
      twigs = [];
      for (k = 0; k < 9; k++) twigs.push({ at: r() * 0.9, dir: tg(r()) + (k % 2 ? 1 : -1) * (0.5 + 0.9 * r()), len: 60 + 50 * r(), n: 18, curve: (k % 2 ? 1 : -1) * 0.02 });
    } else for (k = 0; k < 3; k++) {
      var at = 0.20 + 0.24 * k + 0.06 * r(), a0 = tg(at) + (k % 2 ? 1 : -1) * (0.62 + 0.3 * r());
      twigs[k + 1] = { at: at, dir: a0, len: 56 + 30 * r(), n: 7, curve: (k % 2 ? 1 : -1) * 0.012 };
    }
    for (i = 0; i < twigs.length; i++) {
      var T = twigs[i], O = tw(T.at), pt = function (s) { var a = T.dir + T.curve * s * s * 60; return [O[0] + Math.cos(a) * T.len * s, O[1] + Math.sin(a) * T.len * s]; };
      for (j = 0; j <= 60; j++) { var q = pt(j / 60); disc(R, q[0], q[1] * YK, (i === 0 ? 2.0 : 1.5) * (1 - 0.55 * j / 60), [0.105, 0.08, 0.05], YK); }
      for (j = 0; j < T.n; j++) {
        var s = 0.12 + 0.84 * (j + 0.5) / T.n, A = pt(s), a2 = pt(Math.min(1, s + 0.03)), tga = Math.atan2(a2[1] - A[1], a2[0] - A[0]), sd = j % 2 ? 1 : -1;
        var ang = tga + sd * (0.70 + 0.5 * r()) + (r() - 0.5) * 0.3, L = (l0 + (l1 - l0) * s) * (0.85 + 0.3 * r()) * (i === 0 ? 1 : 0.9), W = L * widK * (0.9 + 0.2 * r());
        leaves.push({ cx: A[0] + Math.cos(ang) * (L * 0.9 + 2), cy: A[1] + Math.sin(ang) * (L * 0.9 + 2), L: L, W: W, ca: Math.cos(ang), sa: Math.sin(ang),
          sh: 0.22 + 0.5 * r() + 0.14 * s, h: (r() - 0.5) * 2, fd: r() < 0.5 ? 1 : -1, z: r() + (i === 0 ? 0 : -0.35) });
      }
    }
    leaves.sort(function (p, q) { return p.z - q.z; });
    for (i = 0; i < leaves.length; i++) {
      var Lf = leaves[i], rr = Math.ceil((Lf.L + Lf.W + 2) * YK), tyy = Lf.cy * YK, lx, ly, e;
      for (ly = -rr; ly <= rr; ly++) for (lx = -rr; lx <= rr; lx++) {
        e = leafShape(Lf.cx + lx, Lf.cy + ly / YK, Lf.cx, Lf.cy, Lf.L, Lf.W, Lf.ca, Lf.sa);
        if (!e || e[0] <= 0) continue;
        var mid = Math.min(1, Math.abs(e[2]) * 10);
        var lit = Lf.sh + 0.20 * e[1] - 0.16 * e[2] * e[2] + 0.11 * (1 - mid) + Lf.fd * e[2] * 0.12 + 0.03 * Math.sin(e[1] * 44 - Math.abs(e[2]) * 8)
          - (Lf.z < 0.35 ? 0.34 : 0) + 0.12 * Math.exp(-((e[1] - 0.45) * (e[1] - 0.45) + (e[2] + 0.25) * (e[2] + 0.25)) * 7);   // 后层压暗、左上高光
        var c = mix3(colA, colB, RL.CL(lit, 0, 1));
        c[0] *= 1 + 0.22 * Lf.h; c[2] *= 1 - 0.18 * Lf.h;
        R.put((Lf.cx + lx) | 0, (tyy + ly) | 0, c[0], c[1], c[2], e[0]);
      }
    }
    return R.out(x, y);
  };
}
/* ---- 针叶叶簇（2 松 / 3 云杉冷杉）----
 * 枝干自上而下（卡片长轴 = 小枝方向）；针叶分后层（暗）与前层（亮）两批，绕枝左右放射、向尖端方向微扫。
 * 松：长针在枝端成束（叶囊）；云杉/冷杉：短密针沿枝全长分布，中部最长。 */
function needleSpray(seed, kind, colA, colB) {
  var R = null, YK = 2.2, CH = 256 / YK;
  return function (x, y) {
    if (R) return R.out(x, y);
    var r = G.rng(seed), pine = kind === 'pine', i, nd = [], count = pine ? 560 : 320;
    var tw = function (s) { return [128 + 4 * Math.sin(s * 3 + seed), 6 + (CH - 12) * s]; };
    R = new Raster();
    for (i = 0; i <= 120; i++) { var A = tw(i / 120); disc(R, A[0], A[1] * YK, 2.2 - 1.2 * i / 120, [0.13, 0.10, 0.06], YK); }
    for (i = 0; i < count; i++) {
      var layer = i < count * 0.45 ? 0 : 1, side = r() < 0.5 ? -1 : 1, s, ang, L;
      if (pine) {
        // 松：枝端 60% 段密生长针，每根针与枝轴夹角 15°..130°，长短交错，形成饱满的“刷状”针束
        var fa = (r() * 6) | 0; s = 0.38 + 0.10 * fa + (r() - 0.5) * 0.05;
        ang = side * (0.28 + 0.19 * fa + 0.5 * r()) + (r() - 0.5) * 0.5;
        L = (40 + 30 * r()) * (0.75 + 0.35 * s);
      } else {
        s = 0.03 + 0.94 * r();
        ang = side * (0.9 + 0.75 * r());
        L = (22 + 13 * Math.pow(Math.sin(Math.PI * s), 0.6)) * (0.8 + 0.4 * r());
      }
      var P = tw(s), dy = Math.PI / 2 + ang;                                       // 枝轴朝 +y，针叶相对枝轴偏 ang
      nd.push({ ax: P[0], ay: P[1], bx: P[0] + Math.cos(dy) * L, by: P[1] + Math.sin(dy) * L, w: (pine ? 0.9 : 1.15) * (0.8 + 0.4 * r()), sh: 0.22 + 0.66 * r(), k: layer * 10 + r() });
    }
    nd.sort(function (p, q) { return p.k - q.k; });
    for (i = 0; i < nd.length; i++) {
      var N = nd[i], vx = N.bx - N.ax, vy = N.by - N.ay, l2 = vx * vx + vy * vy, rad = (N.w + Math.sqrt(l2)) * YK, rr = Math.ceil(rad), dark = N.k < 10 ? 0.52 : 1, lay = N.ay * YK, lx, ly;
      for (ly = -rr; ly <= rr; ly++) for (lx = -rr; lx <= rr; lx++) {
        var wx = lx, wy = ly / YK, t = RL.CL((wx * vx + wy * vy) / l2, 0, 1), dx = wx - vx * t, dy2 = wy - vy * t;
        var cov = RL.CL(N.w * (1 - 0.6 * t) - Math.hypot(dx, dy2) + 0.5, 0, 1);
        if (cov <= 0) continue;
        var c = mix3(colA, colB, RL.CL((N.sh + 0.18 * t) * dark, 0, 1));
        R.put((N.ax + lx) | 0, (lay + ly) | 0, c[0], c[1], c[2], cov);
      }
    }
    return R.out(x, y);
  };
}
/* ---- 叶团卡片（1 / 13 灰叶 / 14 花 / 15 蕨类 / 21 黄杨小叶）---- */
function blobTile(seed, n, rad, colA, colB, opts) {
  opts = opts || {};
  var R = null;
  return function (x, y) {
    if (R) return R.out(x, y);
    R = new Raster();
    var r = G.rng(seed), i, k;
    var pts = [];
    for (i = 0; i < n; i++) {
      var a = r() * TAU, rr = Math.sqrt(r()), cx = 128 + Math.cos(a) * rr * (112 - rad * 0.6), cy = 128 + Math.sin(a) * rr * (112 - rad * 0.6) * (opts.flat ? 0.8 : 1);
      pts.push({ x: cx, y: cy, z: Math.sqrt(Math.max(0, 1 - rr * rr)) * (0.4 + 0.6 * r()), rr: rad * (0.6 + 0.7 * r()), s: r(), t: r() });
    }
    pts.sort(function (p, q) { return p.z - q.z; });                    // 后面的先画
    for (k = 0; k < pts.length; k++) {
      var p = pts[k], rr2 = Math.ceil(p.rr);
      for (var yy = -rr2; yy <= rr2; yy++) for (var xx = -rr2; xx <= rr2; xx++) {
        var px = (p.x + xx) | 0, py = (p.y + yy) | 0, d = Math.hypot(xx, yy) / p.rr;
        if (d > 1.15) continue;
        var n2 = RL.vn(px * 0.22 + seed, py * 0.22, 3), n3 = RL.vn(px * 0.95, py * 0.95 + seed, 5);
        var cov = RL.CL((1 - d) * p.rr * 0.28 + 0.5 - (n2 - 0.5) * 1.6, 0, 1);
        if (n3 < (opts.holes || 0.38)) cov *= 0.1;                       // 叶间缝隙
        if (cov <= 0) continue;
        var lit = 0.22 + 0.78 * Math.pow(p.z, 0.8) + 0.18 * (-xx / p.rr) - 0.22 * (yy / p.rr) + 0.25 * (RL.vn(px * 0.7, py * 0.7, 9) - 0.5) + 0.2 * (p.s - 0.5) + 0.22 * (RL.vn(px * 0.42, py * 0.42, 7) - 0.5);
        var c = mix3(colA, colB, RL.CL(lit, 0, 1));
        if (opts.flowers && RL.ih(px, py, seed + 7) > 0.986) c = [0.85, 0.45 + 0.4 * p.t, 0.55 + 0.3 * (1 - p.t)];
        R.put(px, py, c[0], c[1], c[2], cov);
      }
    }
    return R.out(x, y);
  };
}
/* ---- 草丛（5 鲜草 / 12 枯草）---- */
function tuft(seed, n, colA, colB, tipCol, leanK) {
  var r = G.rng(seed), blades = [], i, k;
  for (i = 0; i < n; i++) {
    var x0 = 128 + (r() - 0.5) * 26, h = 80 + 165 * Math.pow(r(), 0.7), lean = (r() - 0.5) * 2 * leanK * (h / 245), pts = [];
    for (k = 0; k <= 3; k++) { var t = k / 3; pts.push(x0 + lean * t * t * 1.0 + (r() - 0.5) * 2, 253 - h * t); }
    blades.push({ p: pts, w: 3.2 + 3.5 * r(), sh: r(), dry: r() });
  }
  return function (x, y) {
    var best = 0, bi = -1, i;
    for (i = 0; i < blades.length; i++) {
      var B = blades[i]; if (Math.abs(x - B.p[0]) > 120) continue;
      var c = strip(x, y, B.p, B.w, 0.7);
      if (c > best) { best = c; bi = i; }
    }
    if (best <= 0) return [0, 0, 0, 0];
    var B2 = blades[bi], t = RL.CL((253 - y) / Math.max(1, 253 - B2.p[7]), 0, 1);
    var c3 = mix3(mix3(colA, colB, B2.sh * 0.6 + 0.3 * t), tipCol, Math.pow(t, 3) * 0.7);
    return [sB(c3[0]), sB(c3[1]), sB(c3[2]), best * 255];
  };
}
/* ---- 丝兰莲座（4）---- */
TILES[4] = function (x, y) {
  var r = G.rng(44), best = 0, sh = 0, edge = 0, i;
  for (i = 0; i < 11; i++) {
    var a = -Math.PI / 2 + (i / 10 - 0.5) * 2.5 + (r() - 0.5) * 0.12, L = 130 + 100 * r() * (1 - Math.abs(i / 10 - 0.5)), dx = x - 128, dy = y - 250;
    var t = (dx * Math.cos(a) + dy * Math.sin(a)) / L, lat = Math.abs(-dx * Math.sin(a) + dy * Math.cos(a)), w = 13 * Math.pow(Math.max(0, 1 - t), 0.75) * (1 + 0.35 * Math.sin(t * 3.14));
    if (t < 0 || t > 1) continue;
    var cov = RL.CL(w - lat + 0.5, 0, 1);
    if (cov > best) { best = cov; sh = r(); edge = RL.SS(1.6, 0.4, w - lat); }
  }
  if (best <= 0) return [0, 0, 0, 0];
  var c = mix3([0.055, 0.10, 0.055], [0.14, 0.20, 0.11], 0.35 + 0.4 * sh);
  c = mix3(c, [0.34, 0.33, 0.24], edge * 0.7);
  return [sB(c[0]), sB(c[1]), sB(c[2]), best * 255];
};
/* ---- 棕榈叶（6）---- */
TILES[6] = function (x, y) {
  var r = G.rng(66), best = 0, sh = 0, i, s;
  var rx = function (s) { return 128 + 12 * s * s; }, ry = function (s) { return 250 - s * 232; };
  for (i = 0; i < 34; i++) {
    s = 0.06 + 0.92 * (i + 0.5) / 34;
    var L = 18 + 92 * Math.pow(Math.sin(3.1416 * (0.12 + 0.8 * s)), 0.8);
    for (var sd = -1; sd <= 1; sd += 2) {
      var ax = rx(s), ay = ry(s), a = -Math.PI / 2 + sd * (0.62 + 0.5 * s);
      var bx = ax + Math.cos(a) * L, by = ay + Math.sin(a) * L + L * 0.42;
      if (Math.abs(x - ax) > L + 4 || Math.abs(y - ay) > L + 4) continue;
      var c = cap(x, y, ax, ay, bx, by, 3.6 * (1 - 0.5 * s) * (0.8 + 0.4 * r()));
      if (c > best) { best = c; sh = 0.35 + 0.5 * r() + 0.25 * s; }
    }
  }
  var rc = cap(x, y, 128, 252, 140, 18, 3.4 - 2 * RL.CL((250 - y) / 232, 0, 1));
  if (best <= 0 && rc <= 0) return [0, 0, 0, 0];
  if (rc > best) return [sB(0.30), sB(0.30), sB(0.10), rc * 255];
  var c2 = mix3([0.035, 0.11, 0.022], [0.13, 0.30, 0.05], sh);
  return [sB(c2[0]), sB(c2[1]), sB(c2[2]), best * 255];
};
/* ---- 沙漠灌丛（13）：细枝 + 密集小灰叶 ---- */
TILES[13] = function (x, y) {
  var R = TILES[13].R;
  if (R) return R.out(x, y);
  R = TILES[13].R = new Raster();
  var r = G.rng(1313), i, k;
  for (i = 0; i < 7; i++) {
    var a = -Math.PI / 2 + (i / 6 - 0.5) * 1.9 + (r() - 0.5) * 0.2, L = 70 + 90 * r(), ex = 128 + Math.cos(a) * L, ey = 248 + Math.sin(a) * L;
    for (k = 0; k < 34; k++) {
      var t = 0.15 + 0.85 * k / 34, px = 128 + (ex - 128) * t + (r() - 0.5) * 14, py = 248 + (ey - 248) * t + (r() - 0.5) * 14, s = r();
      R.put(px | 0, py | 0, 0.09 + 0.1 * s, 0.12 + 0.12 * s, 0.075 + 0.07 * s, 0.95);
      R.put((px | 0) + 1, (py | 0) + (r() < 0.5 ? 1 : 0), 0.12 + 0.1 * s, 0.15 + 0.12 * s, 0.09 + 0.07 * s, 0.9);
    }
  }
  return R.out(x, y);
};
/* ---- 树皮（16 阔叶 / 17 白桦 / 18 棕榈环痕 / 19 云杉鳞片 / 20 枯木）---- */
TILES[16] = function (x, y) {
  var n = RL.fbm(x * 0.055 + 3, y * 0.014, 4, 11), v = RL.vn(x * 0.31, y * 0.09, 13), k = Math.pow(RL.CL(n * 1.5 - 0.2, 0, 1), 1.4);
  var c = mix3([0.045, 0.033, 0.024], [0.23, 0.17, 0.125], k * (0.75 + 0.5 * v));
  if (n < 0.36) c = mix3(c, [0.02, 0.016, 0.012], 0.8);
  return [sB(c[0]), sB(c[1]), sB(c[2]), 255];
};
TILES[17] = function (x, y) {
  var n = RL.fbm(x * 0.08, y * 0.05, 3, 17), c = [0.66 * (0.82 + 0.3 * n), 0.64 * (0.82 + 0.3 * n), 0.58 * (0.82 + 0.3 * n)];
  var hx = RL.ih(Math.floor(x / 7), Math.floor(y / 11), 5), ly = (y % 11) / 11 - 0.5, lx = (x % 7) / 7 - 0.5;
  if (hx > 0.55 && Math.abs(ly) < 0.22 * (0.4 + hx) && Math.abs(lx) < 0.45) { var d = RL.SS(0.22, 0.1, Math.abs(ly)); c = mix3(c, [0.035, 0.03, 0.028], d * 0.9); }
  var g = RL.fbm(x * 0.03 + 9, y * 0.06, 3, 19); if (g > 0.6) c = mix3(c, [0.12, 0.11, 0.09], (g - 0.6) * 1.6);
  return [sB(c[0]), sB(c[1]), sB(c[2]), 255];
};
TILES[18] = function (x, y) {
  var b = 0.5 + 0.5 * Math.sin(y / 256 * TAU * 15 + 2 * RL.vn(x * 0.05, y * 0.2, 4)), f = RL.vn(x * 0.5, y * 0.12, 6);
  var c = mix3([0.16, 0.13, 0.095], [0.42, 0.36, 0.27], Math.pow(b, 2) * (0.8 + 0.4 * f));
  return [sB(c[0]), sB(c[1]), sB(c[2]), 255];
};
TILES[19] = function (x, y) {
  var cx = Math.floor(x / 9 + 0.4 * RL.vn(x * 0.1, y * 0.1, 2)), cy = Math.floor(y / 13), h = RL.ih(cx, cy, 21), fx = (x / 9) % 1, fy = (y / 13) % 1;
  var plate = (fx > 0.08 && fx < 0.92 && fy > 0.18) ? 1 : 0.35;
  var c = mix3([0.055, 0.04, 0.03], [0.24, 0.15, 0.09], 0.25 + 0.7 * h * plate);
  return [sB(c[0]), sB(c[1]), sB(c[2]), 255];
};
TILES[20] = function (x, y) {
  var n = RL.fbm(x * 0.06 + 1, y * 0.012, 4, 23), c = mix3([0.10, 0.09, 0.075], [0.42, 0.38, 0.33], n * 1.3);
  return [sB(c[0]), sB(c[1]), sB(c[2]), 255];
};
/* ---- 整树远景卡（8 阔叶 / 9 云杉 / 10 松 / 11 塔形）----
 * 卡片 UV：v 小 = 卡片底部 = 数据行 0。所以树根在像素行 6、树顶在行 250（hh = (py-6)/244，v 随数据行增大）。
 * 全部解析式：冠形包络 × 方位起伏 → 伪球面法线 → 上左光照；边缘用噪声打孔（配合 alphaTest 不是硬边），
 * 内部用两级噪声做叶团明暗与透光小孔，远看是“一团有体积的叶子”而不是一块色板。 */
function farBroad(seed, colA, colB) {
  var S = seed * 0.013;
  return function (px, py) {
    var hh = (py - 6) / 244, ah = Math.abs(px - 128);
    if (hh < -0.02 || hh > 1.04) return [0, 0, 0, 0];
    var u = (hh - 0.66) / 0.34, e = Math.pow(Math.abs(u), 2.4);
    if (e >= 1.0 || ah > 121) return [0, 0, 0, 0];
    var lob = 1 + 0.13 * Math.sin(px * 0.048 + S) + 0.08 * Math.sin(hh * 9.0 + S * 2.0) + 0.10 * (RL.fbm(px * 0.045 + seed, py * 0.045, 2) - 0.5);
    var hw = 121 * Math.pow(1 - e, 0.50) * lob;
    if (ah > hw) return [0, 0, 0, 0];
    var m = RL.fbm(px * 0.40 + seed, py * 0.40, 3), m2 = RL.vn(px * 1.15, py * 1.15, seed);
    var xn = (px - 128) / (hw || 1), yv = RL.CL((hh - 0.55) / 0.45, -1, 1);
    var lit = 0.30 + 0.22 * yv - 0.30 * xn + 0.55 * (m - 0.5) + 0.14 * (m2 - 0.5);
    var c = mix3(colA, colB, RL.CL(lit, 0, 1));
    var cov = 1, edge = (hw - ah) / (hw * 0.34 + 1);
    if (edge < 1) cov = RL.CL(edge * 1.05 + 0.16 + (m2 - 0.5) * 1.7, 0, 1);        // 轮廓处噪声打孔 → 叶缘
    if (hh < 0.34) cov *= RL.CL((hh - 0.28) / 0.06, 0, 1);                          // 冠底收敛到树干处
    if (cov <= 0.03) return [0, 0, 0, 0];
    return [sB(c[0]), sB(c[1]), sB(c[2]), 255 * cov];
  };
}
function farConifer(seed, colA, colB) {
  var S = seed * 0.017;
  return function (px, py) {
    var hh = (py - 6) / 244, ah = Math.abs(px - 128);
    if (hh < -0.02 || hh > 1.04) return [0, 0, 0, 0];
    var t = hh * 7.4, ti = Math.floor(t), tf = t - ti;
    var hw = 123 * Math.pow(Math.max(0, 1 - hh), 0.92) * (0.80 + 0.25 * (1 - tf)) * (0.94 + 0.10 * Math.sin(ti * 2.1 + S));
    if (hh > 0.975) hw = 3.4;
    if (ah > hw) return [0, 0, 0, 0];
    var m = RL.fbm(px * 0.5 + seed, py * 0.5, 3), m2 = RL.vn(px * 1.35, py * 1.35, seed);
    var xn = (px - 128) / (hw || 1), iw = ah / (hw || 1);
    var lit = 0.34 + 0.22 * (0.5 - tf) - 0.30 * xn + 0.55 * (m - 0.5) + 0.18 * (m2 - 0.5);
    if (Math.abs(tf - 0.07) < 0.045 && iw < 0.93) lit *= 0.58;                      // 每轮枝之间的暗缝
    var c = mix3(colA, colB, RL.CL(lit, 0, 1));
    var cov = 1, edge = (hw - ah) / (hw * 0.30 + 1);
    if (edge < 1) cov = RL.CL(edge * 1.0 + 0.18 + (m2 - 0.5) * 1.8, 0, 1);          // 针叶尖端的碎边
    if (hh < 0.055) cov *= RL.CL(hh / 0.055, 0, 1);
    if (cov <= 0.03) return [0, 0, 0, 0];
    return [sB(c[0]), sB(c[1]), sB(c[2]), 255 * cov];
  };
}
function farPine(seed, colA, colB) {
  var S = seed * 0.019;
  return function (px, py) {
    var hh = (py - 6) / 244, ah = Math.abs(px - 128);
    if (hh < -0.02 || hh > 1.04) return [0, 0, 0, 0];
    var u = (hh - 0.70) / 0.30, e = Math.pow(Math.abs(u), 2.0);
    var lob = 1 + 0.18 * Math.sin(px * 0.036 + S) + 0.10 * Math.sin(hh * 15 + S * 3) + 0.16 * (RL.fbm(px * 0.05 + seed, py * 0.05, 2) - 0.5);
    var hw = 104 * Math.pow(Math.max(0, 1 - e * 0.95), 0.46) * lob;
    if (ah > hw) return [0, 0, 0, 0];                                               // 冠外透明（树干用几何画）
    var m = RL.fbm(px * 0.42 + seed, py * 0.42, 3), m2 = RL.vn(px * 1.2, py * 1.2, seed);
    var xn = (px - 128) / (hw || 1), yv = RL.CL((hh - 0.70) / 0.30, -1, 1);
    var lit = 0.30 + 0.20 * yv - 0.30 * xn + 0.60 * (m - 0.5) + 0.14 * (m2 - 0.5);
    var c = mix3(colA, colB, RL.CL(lit, 0, 1));
    var cov = 1, edge = (hw - ah) / (hw * 0.32 + 1);
    if (edge < 1) cov = RL.CL(edge * 1.05 + 0.16 + (m2 - 0.5) * 1.7, 0, 1);
    if (hh < 0.34) cov *= RL.CL((hh - 0.30) / 0.05, 0, 1);
    if (cov <= 0.03) return [0, 0, 0, 0];
    return [sB(c[0]), sB(c[1]), sB(c[2]), 255 * cov];
  };
}
function farColumn(seed, colA, colB) {
  var S = seed * 0.023;
  return function (px, py) {
    var hh = (py - 6) / 244, ah = Math.abs(px - 128);
    if (hh < -0.02 || hh > 1.04) return [0, 0, 0, 0];
    var hw = 70 * Math.pow(Math.max(0, 1 - Math.pow(hh, 6)), 0.34) * (0.92 + 0.10 * Math.sin(hh * 17 + S));
    if (ah > hw) return [0, 0, 0, 0];
    var m = RL.fbm(px * 0.55 + seed, py * 0.55, 3), m2 = RL.vn(px * 1.4, py * 1.4, seed);
    var xn = (px - 128) / (hw || 1);
    var lit = 0.32 - 0.32 * xn + 0.14 * (1 - hh) + 0.58 * (m - 0.5) + 0.16 * (m2 - 0.5);
    var c = mix3(colA, colB, RL.CL(lit, 0, 1));
    var cov = 1, edge = (hw - ah) / (hw * 0.36 + 1);
    if (edge < 1) cov = RL.CL(edge * 1.05 + 0.16 + (m2 - 0.5) * 1.7, 0, 1);
    if (hh < 0.04) cov *= RL.CL(hh / 0.04, 0, 1);
    if (cov <= 0.03) return [0, 0, 0, 0];
    return [sB(c[0]), sB(c[1]), sB(c[2]), 255 * cov];
  };
}
F._initTiles = function () {
  if (TILES[0]) return;
  // 叶色按真实叶片反射率给（线性：红 ~1%、绿 ~5–14%、蓝 ~1–3%），直射阳光下才不会发黄发白
  var dk = function (a, b, k) { return [[a[0] * k, a[1] * k, a[2] * k], [b[0] * k, b[1] * k, b[2] * k]]; }, c;
  c = dk([0.035, 0.105, 0.018], [0.11, 0.27, 0.05], 0.5); TILES[0] = broadSpray(11, 1.45, 17, 26, c[0], c[1], 0.58);
  c = dk([0.07, 0.17, 0.03], [0.22, 0.40, 0.085], 0.42); TILES[7] = broadSpray(77, 1.6, 13, 19, c[0], c[1], 0.9);
  c = dk([0.03, 0.085, 0.03], [0.10, 0.20, 0.06], 0.55); TILES[2] = needleSpray(22, 'pine', c[0], c[1]);
  c = dk([0.04, 0.10, 0.03], [0.15, 0.29, 0.075], 0.45); TILES[3] = needleSpray(33, 'fir', c[0], c[1]);
  c = dk([0.03, 0.09, 0.018], [0.13, 0.31, 0.06], 0.5); TILES[1] = broadSpray(101, 1.0, 11, 16, c[0], c[1], 0.6, true);
  c = dk([0.03, 0.085, 0.02], [0.12, 0.27, 0.06], 0.55); TILES[21] = blobTile(121, 46, 15, c[0], c[1], { holes: 0.3 });
  c = dk([0.03, 0.09, 0.02], [0.12, 0.28, 0.06], 0.55); TILES[14] = blobTile(114, 34, 20, c[0], c[1], { flowers: true });
  c = dk([0.018, 0.065, 0.016], [0.08, 0.21, 0.05], 0.55); TILES[15] = blobTile(115, 36, 22, c[0], c[1], { holes: 0.3 });
  TILES[5] = tuft(55, 30, [0.045, 0.13, 0.022], [0.11, 0.25, 0.05], [0.30, 0.34, 0.10], 90);
  TILES[12] = tuft(66, 22, [0.20, 0.15, 0.06], [0.34, 0.26, 0.11], [0.48, 0.40, 0.20], 130);
  c = dk([0.028, 0.085, 0.016], [0.14, 0.32, 0.06], 0.38); TILES[8] = farBroad(88, c[0], c[1], 620);
  c = dk([0.018, 0.055, 0.024], [0.08, 0.17, 0.055], 0.6); TILES[9] = farConifer(99, c[0], c[1]);
  c = dk([0.028, 0.075, 0.03], [0.10, 0.20, 0.06], 0.42); TILES[10] = farPine(100, c[0], c[1]);
  c = dk([0.04, 0.10, 0.025], [0.15, 0.28, 0.06], 0.5); TILES[11] = farColumn(111, c[0], c[1]);
};

/* ---------- 树种（单位高 1） ---------- */
// kind: broad 阔叶 / conifer 轮生针叶 / pine 松
var SP = F.SP = {
  banyan:   { kind: 'broad', leaf: 0, far: 8, bark: 16, crown: [0.34, 0.98], Rx: 0.52, Ry: 0.33, yc: 0.66, limbs: [5, 7], rb: 0.026, depth: 3, fill: 220, spray: [0.076], step: 0.018, up: 0.5, tint: [1, 1, 1], H: [9, 15] },
  camphor:  { kind: 'broad', leaf: 0, far: 8, bark: 16, crown: [0.38, 0.98], Rx: 0.42, Ry: 0.31, yc: 0.69, limbs: [4, 5], rb: 0.024, depth: 3, fill: 170, spray: [0.070], step: 0.016, up: 0.6, tint: [1.00, 1.00, 0.94], H: [10, 14] },
  plane:    { kind: 'broad', leaf: 7, far: 8, bark: 17, crown: [0.42, 0.98], Rx: 0.40, Ry: 0.28, yc: 0.70, limbs: [4, 5], rb: 0.024, depth: 3, fill: 170, spray: [0.068], step: 0.016, up: 0.55, tint: [0.98, 1.00, 0.95], H: [10, 14] },
  birch:    { kind: 'broad', leaf: 7, far: 8, bark: 17, crown: [0.28, 0.98], Rx: 0.30, Ry: 0.36, yc: 0.63, limbs: [5, 6], rb: 0.018, depth: 3, fill: 140, spray: [0.056], step: 0.014, up: 0.8, tint: [0.88, 0.94, 0.80], H: [9, 15] },
  cotton:   { kind: 'broad', leaf: 7, far: 8, bark: 20, crown: [0.28, 0.98], Rx: 0.46, Ry: 0.36, yc: 0.63, limbs: [4, 6], rb: 0.022, depth: 3, fill: 190, spray: [0.066], step: 0.016, up: 0.5, tint: [1.02, 1.00, 0.94], H: [7, 12], gnarl: 0.5 },
  larch:    { kind: 'conifer', leaf: 3, far: 11, bark: 16, crown: [0.20, 0.98], Rx: 0.24, whorl: 0.075, nB: 5, taper: 0.55, droop: 0.5, spray: [0.110], step: 0.030, rb: 0.020, tint: [0.90, 0.94, 0.74], H: [10, 16] },
  juniper:  { kind: 'broad', leaf: 3, far: 10, bark: 20, crown: [0.10, 0.98], Rx: 0.42, Ry: 0.46, yc: 0.52, limbs: [4, 6], rb: 0.024, depth: 2, fill: 90, spray: [0.060], step: 0.020, up: 0.25, tint: [0.84, 0.93, 0.82], H: [4, 8], gnarl: 1.2, stems: [2, 3] },
  spruce:   { kind: 'conifer', leaf: 3, far: 9, bark: 19, crown: [0.10, 0.99], Rx: 0.19, whorl: 0.080, nB: 5, taper: 0.85, droop: 0.9, spray: [0.115], step: 0.050, rb: 0.021, tint: [0.86, 0.94, 0.88], H: [14, 26] },
  fir:      { kind: 'conifer', leaf: 3, far: 9, bark: 16, crown: [0.16, 0.99], Rx: 0.21, whorl: 0.085, nB: 5, taper: 0.72, droop: 0.3, spray: [0.115], step: 0.050, rb: 0.022, tint: [0.90, 0.96, 0.90], H: [14, 24] },
  casuarina:{ kind: 'conifer', leaf: 3, far: 11, bark: 16, crown: [0.12, 0.99], Rx: 0.16, whorl: 0.088, nB: 5, taper: 0.95, droop: 0.2, spray: [0.110], step: 0.050, rb: 0.020, tint: [1.00, 1.04, 0.95], H: [12, 20] },
  pinyon:   { kind: 'pine', leaf: 2, far: 10, bark: 16, crown: [0.24, 0.98], Rx: 0.36, whorl: 0.10, nB: 5, taper: 0.55, inc: 0.75, spray: [0.105], step: 0.022, rb: 0.026, tint: [0.88, 0.94, 0.84], H: [4, 8], gnarl: 0.8 },
  pine:     { kind: 'pine', leaf: 2, far: 10, bark: 16, crown: [0.40, 0.98], Rx: 0.34, whorl: 0.10, nB: 5, taper: 0.6, inc: 0.65, spray: [0.115], step: 0.022, rb: 0.022, tint: [0.92, 0.97, 0.86], H: [10, 18] },
  palm:     { kind: 'palm', far: 11, H: [7, 12] }
};

/* ---------- 随机游走：沿方向 d0 长 len 的折线 ---------- */
function walk(p0, d0, len, nSeg, o, r) {
  var pts = [p0.slice()], d = d0.slice(), ds = len / nSeg, i, s, sd, o2, uy, k, g1, g2;
  var side = RL.nrm(RL.cross(d0, Math.abs(d0[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
  for (i = 1; i <= nSeg; i++) {
    s = i / nSeg;
    // up：向上（趋光）为正、下垂（重力）为负，随枝条伸出比例增大；tipUp：枝梢回翘
    var up = (o.up || 0) - (o.grav || 0) * s - (o.grav2 || 0) * s * s + (o.tipUp || 0) * Math.pow(s, 6);
    k = (o.wig || 0) * Math.sqrt(ds);
    sd = RL.cross(d, [0, 1, 0]); sd = Math.hypot(sd[0], sd[1], sd[2]) < 0.15 ? side : RL.nrm(sd);
    o2 = RL.cross(d, sd);
    uy = d[1];
    g1 = RL.gauss(r) * k; g2 = RL.gauss(r) * k;
    d = RL.nrm([d[0] + (-d[0] * uy * up + sd[0] * g1 + o2[0] * g2) * ds,
                d[1] + ((1 - uy * uy) * up + sd[1] * g1 + o2[1] * g2) * ds,
                d[2] + (-d[2] * uy * up + sd[2] * g1 + o2[2] * g2) * ds]);
    pts.push([pts[i - 1][0] + d[0] * ds, pts[i - 1][1] + d[1] * ds, pts[i - 1][2] + d[2] * ds]);
  }
  return pts;
}
function at(pts, t) {
  var f = RL.CL(t, 0, 0.9999) * (pts.length - 1), i = f | 0, k = f - i;
  return [RL.lerp3(pts[i], pts[i + 1], k), RL.nrm([pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2]])];
}

/* ---------- 树木几何生成 ---------- */
var XA = { aW1: 4, aW2: 4, aLeaf: 4, aFl: 3 };
F._geoCache = {};
// lod: 0 近景全叶簇，1 中景树干 + 叶团，2 远景交叉卡
F.geo = function (name, variant, lod) {
  var key = name + '_' + variant + '_' + lod;
  if (F._geoCache[key]) return F._geoCache[key];
  F._initTiles();
  var sp = SP[name], seed = 1000 + variant * 37 + name.length * 11, S;
  if (sp.kind === 'palm') S = palm(sp, seed, lod);
  else if (lod === 2) S = farCards(sp, seed);
  else { S = grow(sp, seed, lod); S.unit(); }
  return (F._geoCache[key] = S.geo({ name: name, lod: lod }));
};
function farCards(sp, seed) {
  var S = new RL.Soup(XA), r = G.rng(seed), k, a, tile = sp.far, u = F.leafUV(tile);
  var W = { 8: 0.94, 9: 0.50, 10: 0.80, 11: 0.50 }[tile] || 0.8;                 // 卡片宽度按远景图块的实际冠幅给
  F.ensure(tile);
  for (k = 0; k < 3; k++) {
    a = k * Math.PI / 3 + r() * 0.4;
    var cx = Math.cos(a) * W / 2, cz = Math.sin(a) * W / 2, b = k * 4, N = [0, 1, 0];
    var w1 = [0, 0, 0, 0.6], w2 = [0, 0, 0, 1.0];
    var exT = [0, 0, 0, 0.6, 0, 0, 0, 1.0, 0, 0, r(), 0, 0, 1, 0], exB = [0, 0, 0, 0.6, 0, 0, 0, 1.0, 0, 0, r(), 0, 0, 0, 0];
    var i0 = S.v(-cx, -0.02, -cz, 0, 1, 0, u[0], u[1], 0.92 * sp.tint[0], 0.92 * sp.tint[1], 0.92 * sp.tint[2], exB), i1 = S.v(cx, -0.02, cz, 0, 1, 0, u[2], u[1], 0.92 * sp.tint[0], 0.92 * sp.tint[1], 0.92 * sp.tint[2], exB);
    var i2 = S.v(-cx, 1, -cz, 0, 1, 0, u[0], u[3], 1.06 * sp.tint[0], 1.06 * sp.tint[1], 1.04 * sp.tint[2], exT), i3 = S.v(cx, 1, cz, 0, 1, 0, u[2], u[3], 1.06 * sp.tint[0], 1.06 * sp.tint[1], 1.04 * sp.tint[2], exT);
    S.ix.push(i0, i2, i1, i1, i2, i3);
  }
  // 树干：真实几何（贴图里不放树干，避免交叉卡侧视时压出深色竖条）
  if (tile !== 9 && tile !== 11) {
    var cb = tile === 10 ? 0.36 : 0.34, tp = [], rd = [], yy;
    for (k = 0; k <= 3; k++) { yy = cb * k / 3; tp.push([(r() - 0.5) * 0.012, yy - 0.02, (r() - 0.5) * 0.012]); rd.push(0.0135 * (1 - 0.42 * k / 3)); }
    S.tube(tp, rd, 4, function (i, t) { return [0.34 + 0.4 * t, 0.34 + 0.4 * t, 0.34 + 0.4 * t]; },
      function () { return [0, -0.02, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]; }, false);
  }
  return S;
}
function grow(sp, seed, lod) {
  var r = G.rng(seed), S = new RL.Soup(XA), info = { sp: sp, S: S, r: r, lod: lod, sprays: [], maxDepth: sp.kind === 'broad' ? (lod === 1 ? 2 : sp.depth) : 2 };
  var lobe = [r() * 6, r() * 6, r() * 6];
  // 冠幅随方位的起伏（三组谐波），让树冠不是规则椭球
  // 包络 = 超椭球（指数 2.6）：比椭球“方”一些，冠基更平、下层主枝有横向伸展的余地
  var yc = sp.yc != null ? sp.yc : (sp.crown[0] + sp.crown[1]) * 0.5, Ry = sp.Ry || 0.34;
  info.env = function (p) {
    var az = Math.atan2(p[2], p[0]), k = 1 + 0.16 * Math.sin(2 * az + lobe[0]) + 0.12 * Math.sin(3 * az + lobe[1]) + 0.09 * Math.sin(5 * az + lobe[2]);
    return Math.pow(Math.abs(p[0] / (sp.Rx * k)), 2.6) + Math.pow(Math.abs((p[1] - yc) / Ry), 2.6) + Math.pow(Math.abs(p[2] / (sp.Rx * k)), 2.6);
  };
  info.envE = function (p) { return Math.pow(info.env(p), 1 / 2.6); };
  info.sph = function (p) {                                              // 树冠球面法线
    var yc = sp.yc != null ? sp.yc : (sp.crown[0] + sp.crown[1]) * 0.5, n = RL.nrm([p[0] / sp.Rx, (p[1] - yc) / (sp.Ry || 0.34), p[2] / sp.Rx]);
    return sp.kind === 'conifer' || sp.kind === 'pine' ? RL.nrm([n[0], n[1] * 0.6 + 0.5, n[2]]) : RL.nrm([n[0], n[1] * 0.8 + 0.35, n[2]]);
  };
  info.shade = function (p, extra) {                                     // 冠内自遮蔽：越靠外 / 越高越亮
    var e = info.envE(p), h = (p[1] - sp.crown[0]) / (1 - sp.crown[0]);
    return (0.36 + 0.64 * Math.pow(RL.CL(e, 0, 1.1), 0.75)) * (0.80 + 0.36 * RL.CL(h, 0, 1)) * (extra || 1);
  };
  var stems = sp.stems ? sp.stems[0] + (r() < 0.5 ? 1 : 0) : 1, s;
  for (s = 0; s < stems; s++) {
    var lean = stems > 1 ? 0.22 + 0.2 * r() : 0.03 + 0.05 * r(), la = r() * TAU;
    var d0 = RL.nrm([Math.cos(la) * lean, 1, Math.sin(la) * lean]);
    var p0 = stems > 1 ? [Math.cos(la) * 0.012, -0.02, Math.sin(la) * 0.012] : [0, -0.02, 0];
    var topY = stems > 1 ? 0.72 + 0.2 * r() : 1.0;
    trunk(info, p0, d0, topY, s > 0 ? 0.55 : 1);
  }
  if (sp.kind === 'broad' && sp.fill) shellFill(info, lod === 1 ? Math.round(sp.fill * 0.62) : sp.fill);
  return S;
}
// 冠壳填充：在树冠包络的外壳里直接撒叶簇卡片，盖住裸露的主枝，让冠形饱满。
// 卡片朝向以“沿冠面切向铺开”为主、法线朝外（趋光的叶子都铺在冠的外表面）。
function shellFill(info, n) {
  var sp = info.sp, r = info.r, yc = sp.yc, Ry = sp.Ry || 0.34, i, k;
  var lod = info.lod, tile = lod === 1 ? 1 : sp.leaf, kk = lod === 1 ? 3.0 : 1;
  for (i = 0; i < n; i++) {
    var g = [RL.gauss(r), RL.gauss(r), RL.gauss(r)], gl = Math.hypot(g[0], g[1], g[2]) || 1, rad = Math.pow(0.42 + 0.58 * r(), 0.45);
    var p = [g[0] / gl * sp.Rx * rad, yc + g[1] / gl * Ry * rad, g[2] / gl * sp.Rx * rad];
    if (p[1] < sp.crown[0] + 0.03) { i--; continue; }
    var e = info.env(p); if (e > 1.02) { i--; continue; }
    var nv = RL.nrm([g[0] / gl, g[1] / gl * 0.8 + 0.25, g[2] / gl]), tg = RL.nrm(RL.cross(nv, [Math.sin(i * 2.4), 1, Math.cos(i * 2.4)]));
    var d = RL.nrm([tg[0] + RL.gauss(r) * 0.35, tg[1] + 0.45 + RL.gauss(r) * 0.2, tg[2] + RL.gauss(r) * 0.35]);
    var N = RL.nrm([nv[0] + RL.gauss(r) * 0.45, nv[1] + RL.gauss(r) * 0.35 + 0.25, nv[2] + RL.gauss(r) * 0.45]);
    var sc = sp.spray[0] * (0.9 + 0.4 * r()) * kk, pv = [p[0] * 0.35, p[1] - 0.06, p[2] * 0.35, 0.22];
    card(info, p, d, N, tile, sc, sc / (ASP[tile] || 1.6), pv, [0, -0.02, 0, 1], 0.6);
  }
}
function trunk(info, p0, d0, topY, rScale) {
  var sp = info.sp, S = info.S, r = info.r, lod = info.lod;
  var nT = lod === 0 ? 8 : 5, sides = lod === 0 ? 7 : 5, wig = 0.028 + 0.05 * (sp.gnarl || 0);
  var pts = walk(p0, d0, topY, nT, { wig: wig, up: 0.0 }, r), rads = [], i;
  var rb = sp.rb * rScale;
  for (i = 0; i <= nT; i++) { var t = i / nT; rads.push(Math.max(0.0012, rb * (1 - 0.80 * t) * (1 + 1.6 * Math.exp(-t * nT * 1.1)))); }
  var base = [p0[0], p0[1], p0[2], topY];
  F.ensure(sp.bark);
  S.tube(pts, rads, sides, function (i, t) { return [0.58 + 0.42 * t, 0.58 + 0.42 * t, 0.58 + 0.42 * t]; },
    function () { return [base[0], base[1], base[2], topY, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]; }, true);
  // 枯枝（冠基以下）
  if (lod === 0 && sp.kind !== 'pine') for (i = 0; i < 4; i++) {
    var y = 0.06 + r() * Math.max(0.02, sp.crown[0] - 0.08), a = r() * TAU, L = 0.03 + 0.05 * r();
    var q = at(pts, y / topY), d = RL.nrm([Math.cos(a), -0.35 - 0.4 * r(), Math.sin(a)]);
    var e = [q[0][0], q[0][1], q[0][2], topY, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0];
    S.tube([q[0], RL.add(q[0], d, L * 0.6), RL.add(q[0], d, L)], [rb * 0.16, rb * 0.09, 0.001], 3, function () { return [0.45, 0.45, 0.45]; }, function () { return e; }, false);
  }
  if (sp.kind === 'broad') broadBranches(info, pts, topY, rads, base);
  else coniferBranches(info, pts, topY, rads, base);
}
function fitLen(info, P, d, len, r) {                                     // 把枝长裁到树冠包络内
  var lim = 1.0 + (r - 0.5) * 0.12, lo = 0.35, hi = 1.0, k;                     // 下限 0.35：贴近包络的枝也保留一部分长度
  for (k = 0; k < 7; k++) {
    var m = (lo + hi) / 2, e = info.env([P[0] + d[0] * len * m, P[1] + d[1] * len * m, P[2] + d[2] * len * m]);
    if (e < lim) lo = m; else hi = m;
  }
  return len * lo;
}
function broadBranches(info, pts, topY, rads, base) {
  var sp = info.sp, r = info.r, nL = sp.limbs[0] + (r() < (sp.limbs[1] - sp.limbs[0]) ? 1 : 0), az0 = r() * TAU, k;
  for (k = 0; k < nL; k++) {
    var f = nL > 1 ? (k + 0.5) / nL : 0.5, t = sp.crown[0] + (0.95 - sp.crown[0]) * Math.pow(f, 0.75), q = at(pts, t), P = q[0];
    var inc = 1.44 - 0.60 * Math.pow(f, 1.3) + RL.gauss(r) * 0.10, az = az0 + k * 2.39996 + RL.gauss(r) * 0.25;     // 下层主枝近水平（82°），上层收拢（48°）
    var d = [Math.sin(inc) * Math.cos(az), Math.cos(inc), Math.sin(inc) * Math.sin(az)];
    var len = fitLen(info, P, d, sp.Rx * 1.7 / Math.max(0.45, Math.sin(inc)), r);
    if (len < 0.04) continue;
    branch(info, P, d, len, rads[Math.min(rads.length - 1, Math.round(t * (rads.length - 1)))] * 0.62, 1, base, base);
  }
  branch(info, pts[pts.length - 1], [RL.gauss(r) * 0.1, 1, RL.gauss(r) * 0.1], fitLen(info, pts[pts.length - 1], [0, 1, 0], 0.25, r), rads[rads.length - 1] * 0.8, 1, base, base);   // 顶梢继续向上
}
function coniferBranches(info, pts, topY, rads, base) {
  var sp = info.sp, r = info.r, y = sp.crown[0], az0 = r() * TAU, k = 0, n;
  while (y < 0.965) {
    var tt = (y - sp.crown[0]) / (1 - sp.crown[0]);
    n = Math.max(3, Math.round(sp.nB - (sp.nB - 3) * tt + (r() - 0.5)));
    var len0 = sp.Rx * Math.pow(1 - tt, sp.taper) + 0.012;
    for (var j = 0; j < n; j++) {
      var q = at(pts, y / topY), P = q[0], az = az0 + j * TAU / n + k * 0.9 + RL.gauss(r) * 0.18;
      var inc = (sp.inc || 1.5) + RL.gauss(r) * 0.12 + 0.25 * tt;
      var d = [Math.sin(inc) * Math.cos(az), Math.cos(inc), Math.sin(inc) * Math.sin(az)];
      var len = len0 * (0.78 + 0.4 * r()) * (sp.kind === 'pine' ? 1.15 : 1);
      if (len < 0.02) continue;
      branch(info, P, d, len, rads[Math.min(rads.length - 1, Math.round(y / topY * (rads.length - 1)))] * (sp.kind === 'pine' ? 0.6 : 0.5), 1, base, base);
    }
    y += sp.whorl * (1 - 0.45 * tt) * (0.8 + 0.4 * r()) * (info.lod === 1 ? 1.5 : 1); k++;
  }
}
function branch(info, P0, d0, len, rad, depth, pivP, pivG) {
  var sp = info.sp, S = info.S, r = info.r, lod = info.lod, term = depth >= info.maxDepth;
  var isCon = sp.kind !== 'broad', isPine = sp.kind === 'pine', o;
  var nSeg = depth === 1 ? (isCon ? 3 : 4) : 3, sides = depth === 1 ? (lod === 0 ? (isCon ? 3 : 4) : 3) : 3;
  if (isCon) o = { wig: 0.10 + 0.2 * (sp.gnarl || 0), grav: depth === 1 ? 0.45 * sp.droop : 0.2, tipUp: depth === 1 ? 0.5 * sp.droop : 0, up: depth === 1 ? (sp.inc || 1.5) < 1 ? 0.35 : -0.05 : 0.05 };
  else o = { wig: 0.14 + 0.2 * (sp.gnarl || 0), grav: depth === 1 ? 0.28 : 0.20, up: (sp.up || 0.5) * (depth === 1 ? 0.45 : 1.0) };
  var pts = walk(P0, d0, len, nSeg, o, r), rads = [], i;
  for (i = 0; i <= nSeg; i++) rads.push(Math.max(0.0009, rad * Math.pow(1 - 0.86 * i / nSeg, 0.85)));
  var piv1 = [P0[0], P0[1], P0[2], len], piv2 = [pivP[0], pivP[1], pivP[2], pivP[3]];
  if (term) { sprays(info, pts, len, piv1, piv2, depth, null); return; }        // 末级小枝全部由叶簇覆盖，不出管体
  S.tube(pts, rads, sides, function (i, t) { return [0.5 + 0.5 * t, 0.5 + 0.5 * t, 0.5 + 0.5 * t]; },
    function () { return [piv1[0], piv1[1], piv1[2], piv1[3], piv2[0], piv2[1], piv2[2], piv2[3], 2, 0, 0, 0, 0, 0, 0]; }, false);
  // 沿途叶簇：针叶树主枝全长挂针叶；阔叶树一级枝只在末端补、二级枝后半段补
  sprays(info, pts, len, piv1, piv2, depth, isCon ? 0.24 : (depth === 1 ? 0.70 : 0.30));
  var nextTerm = depth + 1 >= info.maxDepth;
  var nC = isCon ? 2 + (r() < (lod === 1 ? 0 : (isPine ? 0.9 : 0.25)) ? 1 : 0)
                 : (lod === 1 ? 2 : (nextTerm ? 2 : 3)) + (r() < 0.65 ? 1 : 0), q, s;
  for (i = 0; i < nC; i++) {
    s = isCon ? 0.30 + 0.62 * (i + 0.5) / nC + (r() - 0.5) * 0.1 : 0.26 + 0.72 * (i + 0.45) / nC + (r() - 0.5) * 0.08;
    q = at(pts, s);
    var ang = (isCon ? 0.75 : 0.78) * (0.75 + 0.5 * r()), phi = r() * Math.PI, dd;
    if (!isCon) phi = (i % 2) * Math.PI + r() * 1.0 + depth * 1.3;                 // 阔叶：侧枝绕枝轴左右交替（叶序）
    dd = RL.dirAround(q[1], ang, phi);
    if (isCon) dd = RL.nrm([dd[0], dd[1] * 0.6 - 0.08, dd[2]]);                     // 针叶树的小枝近水平、略下垂
    else dd = RL.nrm([dd[0], dd[1] + (sp.up || 0.5) * 0.45, dd[2]]);                // 阔叶：侧枝略上扬（趋光）
    var lC = len * (isCon ? 0.42 : 0.56) * (0.75 + 0.5 * r());
    if (!isCon) {
      lC = fitLen(info, q[0], dd, lC, r);
      if (nextTerm) lC = Math.max(lC, 0.045);                                       // 末级小枝保证长度：树冠外层的叶全靠它
    }
    if (lC < 0.02) continue;
    var rC = rad * Math.pow(1 - 0.86 * s, 0.85) * Math.pow(1 / nC, 1 / 2.6) * 1.05;
    branch(info, q[0], dd, lC, rC, depth + 1, piv1, pivP);
  }
  if (isCon) return;                                                                     // 针叶树主枝末端已由沿途针叶覆盖
  q = at(pts, 1);
  var tipLen = len * 0.42 * (0.7 + 0.4 * r());
  if (nextTerm) tipLen = Math.max(tipLen, 0.045);
  if (tipLen >= 0.02) branch(info, q[0], q[1], tipLen, rads[nSeg] * 0.95, depth + 1, piv1, pivP);   // 枝端延续
}
// 叶簇卡片沿枝分布。from=null 表示末级小枝；否则在枝的 [from,1] 段每隔约 0.045 挂一片
function sprays(info, pts, len, piv1, piv2, depth, from) {
  var sp = info.sp, r = info.r, lod = info.lod, i, q, s, n, ss = [], isCon = sp.kind !== 'broad', isPine = sp.kind === 'pine';
  var k = lod === 1 ? 3.0 : 1;
  if (from != null) {
    n = Math.max(1, Math.round(len * (1 - from) / 0.045));
    for (i = 0; i <= n; i++) ss.push(from + (1 - from) * i / n);
    if (lod === 1) ss = ss.length > 2 ? [0.4, 0.72, 1.0] : ss;
  } else if (lod === 1) ss = isCon ? [0.55, 1.0] : [0.35, 0.7, 1.0];
  else if (isPine) ss = [0.35, 0.6, 0.8, 1.0];                                        // 松：针叶成束集中在小枝末端
  else if (isCon) ss = [0.45, 1.0];
  else { n = Math.max(2, Math.round(len / sp.step)); for (i = 0; i <= n; i++) ss.push(0.10 + 0.9 * i / n); }
  for (i = 0; i < ss.length; i++) {
    s = ss[i]; q = at(pts, s);
    var d, N, sc = sp.spray[0] * (0.8 + 0.4 * r()) * k, wc = sc / (ASP[sp.leaf] || 1.6);
    if (isCon) {
      // 针叶：绕枝轴随机一个“侧向”，小枝沿“轴向 + 侧向”伸出并略下垂；卡片法线垂直于两者
      var ax = q[1], ref = Math.abs(ax[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], e1 = RL.nrm(RL.cross(ax, ref)), e2 = RL.nrm(RL.cross(ax, e1)), cp = Math.cos(r() * TAU), spn = Math.sqrt(Math.max(0, 1 - cp * cp));
      var pp = [e1[0] * cp + e2[0] * spn, e1[1] * cp + e2[1] * spn, e1[2] * cp + e2[2] * spn];
      if (from != null) {
        d = RL.nrm([ax[0] * 0.62 + pp[0] * 0.78, ax[1] * 0.62 + pp[1] * 0.78 - 0.15 * (sp.droop || 0.3), ax[2] * 0.62 + pp[2] * 0.78]);
        N = RL.nrm(RL.cross(d, pp));
      } else {
        d = RL.nrm([ax[0] + RL.gauss(r) * 0.3, ax[1] + RL.gauss(r) * 0.3 - 0.1 * (sp.droop || 0.3), ax[2] + RL.gauss(r) * 0.3]);
        N = RL.nrm(RL.cross(d, pp));
      }
    } else {
      var g3 = [RL.gauss(r), RL.gauss(r), RL.gauss(r)];
      d = RL.nrm([q[1][0] * 0.45 + g3[0] * 0.55, q[1][1] * 0.45 + g3[1] * 0.55 + 0.3 * (sp.up || 0) - 0.35 * (sp.droop || 0), q[1][2] * 0.45 + g3[2] * 0.55]);
      N = RL.nrm(g3);
    }
    N = RL.nrm([N[0] + d[0] * RL.gauss(r) * 0.3, N[1] + d[1] * RL.gauss(r) * 0.3, N[2] + d[2] * RL.gauss(r) * 0.3]);
    card(info, q[0], d, N, lod === 1 ? 1 : sp.leaf, sc, wc, piv1, piv2, s);
  }
}
// 一片叶簇卡片：茎在 p，沿 d 生长，面法线约 N
function card(info, p, d, N, tile, len, wid, piv1, piv2, along) {
  var S = info.S, r = info.r, sp = info.sp, u = F.leafUV(tile);
  F.ensure(tile);
  var sd = RL.nrm(RL.cross(N, d));
  if (Math.hypot(sd[0], sd[1], sd[2]) < 0.1) sd = [1, 0, 0];
  var stem = RL.add(p, d, -len * 0.06), top = RL.add(p, d, len * 0.94);
  var w0 = wid * 0.5, w1 = wid;
  var c0 = RL.add(RL.add(stem, sd, -w0), [0, 0, 0]), c1 = RL.add(stem, sd, w0), c2 = RL.add(top, sd, w1), c3 = RL.add(top, sd, -w1);
  var nS = info.sph(top), sh = info.shade(top, 0.86 + 0.28 * r()) * (tile === 1 ? 0.9 : 1), tint = sp.tint;
  var col = [sh * tint[0], sh * tint[1], sh * tint[2]];
  var ty = len * (0.6 + 0.4 * r()), fl = RL.nrm([N[0] + sd[0] * (r() - 0.5) * 0.6, N[1] + 0.05, N[2] + sd[2] * (r() - 0.5) * 0.6]);
  var e0 = [piv1[0], piv1[1], piv1[2], piv1[3], piv2[0], piv2[1], piv2[2], piv2[3], 0, 0, r(), 0, 0, 0, 0];
  var e1 = [piv1[0], piv1[1], piv1[2], piv1[3], piv2[0], piv2[1], piv2[2], piv2[3], 0, 0, e0[10], ty, fl[0], fl[1], fl[2]];
  // 着色法线 = 树冠球面法线（柔和体积）+ 朝上（天空光）+ 卡片自身朝向
  var nx = nS[0] * 0.55 + N[0] * 0.2, ny = nS[1] * 0.55 + 0.5 + N[1] * 0.15, nz = nS[2] * 0.55 + N[2] * 0.2, il = 1 / Math.hypot(nx, ny, nz);
  var i0 = S.v(c0[0], c0[1], c0[2], nx * il, ny * il, nz * il, u[0], u[1], col[0], col[1], col[2], e0);
  var i1 = S.v(c1[0], c1[1], c1[2], nx * il, ny * il, nz * il, u[2], u[1], col[0], col[1], col[2], e0);
  var i2 = S.v(c2[0], c2[1], c2[2], nx * il, ny * il, nz * il, u[2], u[3], col[0] * 1.12, col[1] * 1.12, col[2] * 1.12, e1);
  var i3 = S.v(c3[0], c3[1], c3[2], nx * il, ny * il, nz * il, u[0], u[3], col[0] * 1.12, col[1] * 1.12, col[2] * 1.12, e1);
  S.ix.push(i1, i0, i3, i1, i3, i2);
}
/* ---------- 棕榈 ---------- */
function palm(sp, seed, lod) {
  var S = new RL.Soup(XA), r = G.rng(seed), i, k, t;
  F.ensure(18); F.ensure(6);
  var lean = 0.10 + 0.12 * r(), la = r() * TAU, nT = 9, pts = [], rads = [], p = [0, -0.02, 0], d = [Math.cos(la) * lean * 0.3, 1, Math.sin(la) * lean * 0.3];
  for (i = 0; i <= nT; i++) { pts.push(p.slice()); t = i / nT; rads.push(0.026 * (1 - 0.55 * t) * (1 + 0.8 * Math.exp(-i * 1.5))); p = RL.add(p, d, 1 / nT); d = RL.nrm([d[0] + Math.cos(la) * lean * 0.12, 1, d[2] + Math.sin(la) * lean * 0.12]); }
  var base = [0, -0.02, 0, 1];
  S.tube(pts, rads, lod === 0 ? 9 : 6, function (i, t) { return [0.55 + 0.45 * t, 0.55 + 0.45 * t, 0.55 + 0.45 * t]; },
    function () { return [base[0], base[1], base[2], 1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]; }, true);
  var top = pts[nT], u = F.leafUV(6), nf = lod === 0 ? 17 : 11;
  for (i = 0; i < nf; i++) {
    var a = i * 2.39996 + r() * 0.3, dead = i < 3, pitch = dead ? 2.5 + 0.4 * r() : -0.15 + 1.0 * (i / nf) + (r() - 0.5) * 0.3;
    var L = (0.30 + 0.10 * r()) * (dead ? 0.7 : 1), Wd = 0.115 * (0.85 + 0.3 * r()), segs = 4, row = [];
    var dx = Math.cos(a), dz = Math.sin(a);
    for (k = 0; k <= segs; k++) {
      var s = k / segs, sag = dead ? s * s * 0.9 : (0.25 * s + 0.55 * s * s);
      row.push([top[0] + dx * L * s, top[1] + 0.02 + L * (Math.sin(pitch) * s * 0.6) - sag * L, top[2] + dz * L * s, s]);
    }
    var sh = dead ? [0.55, 0.42, 0.25] : [0.42 + 0.5 * (i / nf) + 0.15 * r(), 0.42 + 0.5 * (i / nf) + 0.15 * r(), 0.42 + 0.5 * (i / nf)];
    var pv = [top[0], top[1], top[2], L], e0 = [pv[0], pv[1], pv[2], L, base[0], base[1], base[2], 1, 0, 0, r(), 0, 0, 0, 0];
    var N = [0, 1, 0], ids = [];
    for (k = 0; k <= segs; k++) {
      var q = row[k], w = Wd * (0.35 + 0.65 * Math.sin(3.1416 * Math.min(1, q[3] * 1.1 + 0.1))) * (q[3] > 0.93 ? 0.3 : 1);
      var e1 = [pv[0], pv[1], pv[2], L, base[0], base[1], base[2], 1, 0, 0, e0[10], L * q[3], 0, 1, 0];
      ids.push(S.v(q[0] - dz * w, q[1], q[2] + dx * w, N[0], N[1], N[2], u[0], u[1] + (u[3] - u[1]) * q[3], sh[0], sh[1], sh[2], e1));
      ids.push(S.v(q[0] + dz * w, q[1], q[2] - dx * w, N[0], N[1], N[2], u[2], u[1] + (u[3] - u[1]) * q[3], sh[0], sh[1], sh[2], e1));
    }
    for (k = 0; k < segs; k++) { var b0 = ids[k * 2]; S.ix.push(b0, b0 + 2, b0 + 1, b0 + 1, b0 + 2, b0 + 3); }
  }
  if (lod === 0) for (i = 0; i < 5; i++) {                                 // 椰果
    var ca = r() * TAU, cp = top;
    S.cyl(cp[0] + Math.cos(ca) * 0.018, cp[1] - 0.035 - 0.02 * r(), cp[2] + Math.sin(ca) * 0.018, 0.011, 0.011, 0.022, 5, [0.30, 0.36, 0.12], true, true);
  }
  return S;
}

/* ---------- 灌木 / 草丛几何 ---------- */
F.shrubGeo = function (name, variant) {
  var key = 'shrub_' + name + '_' + variant;
  if (F._geoCache[key]) return F._geoCache[key];
  F._initTiles();
  var def = SHR[name], r = G.rng(500 + variant * 13 + name.length), S = new RL.Soup(XA), i, k;
  F.ensure(def.tile); F.ensure(20);
  var nT = def.twigs, tips = [];
  for (i = 0; i < nT; i++) {
    var a = r() * TAU, inc = 0.35 + 0.6 * r(), L = 0.45 + 0.5 * r();
    var d = [Math.sin(inc) * Math.cos(a), Math.cos(inc), Math.sin(inc) * Math.sin(a)], p = [0, -0.02, 0], pts = [p.slice()];
    for (k = 1; k <= 3; k++) { p = RL.add(p, d, L / 3); pts.push(p.slice()); d = RL.nrm([d[0] + RL.gauss(r) * 0.25, d[1] + 0.1, d[2] + RL.gauss(r) * 0.25]); }
    var base = [0, 0, 0, 1];
    S.tube(pts, [0.014, 0.010, 0.006, 0.003], 3, function (i, t) { return [0.45 + 0.4 * t, 0.45 + 0.4 * t, 0.45 + 0.4 * t]; },
      function () { return [0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]; }, false);
    tips.push({ p: p, a: a });
    if (i % 2 === 0) tips.push({ p: pts[2], a: a });
  }
  var u = F.leafUV(def.tile);
  tips.forEach(function (tp) {
    for (k = 0; k < 2; k++) {
      var sz = def.size * (0.8 + 0.4 * r()), N = RL.nrm([Math.cos(tp.a) + RL.gauss(r) * 0.8, 0.8 + RL.gauss(r) * 0.5, Math.sin(tp.a) + RL.gauss(r) * 0.8]);
      var d2 = RL.nrm([RL.gauss(r) * 0.3, 1, RL.gauss(r) * 0.3]), sd = RL.nrm(RL.cross(N, d2)), c = tp.p, sh = 0.62 + 0.5 * r() * (0.5 + 0.5 * c[1] / def.size);
      var e = [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, r(), sz, 0, 1, 0], ids = [];
      var q4 = [RL.add(RL.add(c, sd, -sz), d2, -sz * 0.45), RL.add(RL.add(c, sd, sz), d2, -sz * 0.45), RL.add(RL.add(c, sd, sz), d2, sz * 0.75), RL.add(RL.add(c, sd, -sz), d2, sz * 0.75)];
      var uv4 = [[u[0], u[1]], [u[2], u[1]], [u[2], u[3]], [u[0], u[3]]];
      for (var m = 0; m < 4; m++) ids.push(S.v(q4[m][0], q4[m][1], q4[m][2], N[0], N[1], N[2], uv4[m][0], uv4[m][1], sh, sh, sh, e));
      S.ix.push(ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]);
    }
  });
  return (F._geoCache[key] = S.geo({ name: name, lod: 0 }));
};
var SHR = {
  sage:   { tile: 13, twigs: 4, size: 0.42 },
  rhodo:  { tile: 15, twigs: 5, size: 0.46 },
  hibiscus:{ tile: 14, twigs: 5, size: 0.44 },
  boxwood:{ tile: 21, twigs: 4, size: 0.40 },
  juniperBush: { tile: 3, twigs: 4, size: 0.44 },
  fern:   { tile: 15, twigs: 2, size: 0.38 }
};
F.grassGeo = function (tile, variant, w, h) {
  var key = 'grass_' + tile + '_' + variant;
  if (F._geoCache[key]) return F._geoCache[key];
  F._initTiles(); F.ensure(tile);
  var S = new RL.Soup(XA), u = F.leafUV(tile), r = G.rng(900 + variant * 7 + tile), k, a;
  for (k = 0; k < 3; k++) {
    a = k * Math.PI / 3 + r() * 0.5;
    var cx = Math.cos(a) * w / 2, cz = Math.sin(a) * w / 2, e0 = [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, r(), 0, 0, 1, 0], e1 = [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, e0[10], h * 1.3, 0, 1, 0];
    var i0 = S.v(-cx, -0.02, -cz, 0, 1, 0, u[0], u[1], 0.7, 0.7, 0.7, e0), i1 = S.v(cx, -0.02, cz, 0, 1, 0, u[2], u[1], 0.7, 0.7, 0.7, e0);
    var i2 = S.v(-cx, h, -cz, 0, 1, 0, u[0], u[3], 1.05, 1.05, 1.02, e1), i3 = S.v(cx, h, cz, 0, 1, 0, u[2], u[3], 1.05, 1.05, 1.02, e1);
    S.ix.push(i0, i2, i1, i1, i2, i3);
  }
  return (F._geoCache[key] = S.geo({ name: 'grass', lod: 0 }));
};
// 丝兰：三片交叉莲座卡 + 可选花莛
F.yuccaGeo = function (variant, stalk) {
  var key = 'yucca_' + variant + '_' + stalk;
  if (F._geoCache[key]) return F._geoCache[key];
  F._initTiles(); F.ensure(4); F.ensure(20);
  var S = new RL.Soup(XA), u = F.leafUV(4), r = G.rng(700 + variant * 11), k, a, w = 1.5 + 0.5 * r();
  for (k = 0; k < 3; k++) {
    a = k * Math.PI / 3 + r() * 0.4;
    var cx = Math.cos(a) * w / 2, cz = Math.sin(a) * w / 2, e0 = [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, r(), 0, 0, 1, 0], e1 = [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, e0[10], 0.9, 0, 1, 0];
    var i0 = S.v(-cx, -0.03, -cz, 0, 1, 0, u[0], u[1], 0.72, 0.72, 0.72, e0), i1 = S.v(cx, -0.03, cz, 0, 1, 0, u[2], u[1], 0.72, 0.72, 0.72, e0);
    var i2 = S.v(-cx, w * 0.98, -cz, 0, 1, 0, u[0], u[3], 1.0, 1.0, 1.0, e1), i3 = S.v(cx, w * 0.98, cz, 0, 1, 0, u[2], u[3], 1.0, 1.0, 1.0, e1);
    S.ix.push(i0, i2, i1, i1, i2, i3);
  }
  if (stalk) {
    var h = 2.0 + 0.8 * r(), top = [0.05, h, 0.02];
    S.tube([[0, 0.2, 0], [0.02, h * 0.5, 0.01], top], [0.016, 0.012, 0.008], 4, function () { return [0.5, 0.52, 0.42]; }, function () { return [0, 0, 0, h, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]; }, false);
    var uc = F.leafUV(12); F.ensure(12);
    for (k = 0; k < 3; k++) {
      a = k * Math.PI / 3; var cx = Math.cos(a) * 0.28, cz = Math.sin(a) * 0.28;
      var e0 = [0, 0, 0, h, 0, 0, 0, 0, 0, 0, r(), 0.5, 0, 1, 0];
      var p0 = top, p1 = [top[0], top[1] + 0.62, top[2]];
      var j0 = S.v(p0[0] - cx, p0[1], p0[2] - cz, 0, 1, 0, uc[0], uc[1], 1.0, 1.0, 1.0, e0), j1 = S.v(p0[0] + cx, p0[1], p0[2] + cz, 0, 1, 0, uc[2], uc[1], 1.0, 1.0, 1.0, e0);
      var j2 = S.v(p1[0] - cx * 0.5, p1[1], p1[2] - cz * 0.5, 0, 1, 0, uc[0], uc[3], 1.1, 1.05, 0.9, e0), j3 = S.v(p1[0] + cx * 0.5, p1[1], p1[2] + cz * 0.5, 0, 1, 0, uc[2], uc[3], 1.1, 1.05, 0.9, e0);
      S.ix.push(j0, j2, j1, j1, j2, j3);
    }
  }
  return (F._geoCache[key] = S.geo({ name: 'yucca', lod: 0 }));
};

/* ---------- 叶片材质 ---------- */
function atlasPatch(sh) {
  sh.vertexShader = 'attribute vec4 aLeaf;\nvarying float vBark;\n' + sh.vertexShader
    .replace('#include <uv_vertex>', '#include <uv_vertex>\nvBark = step(1.5, aLeaf.x);');
  sh.fragmentShader = 'varying float vBark;\n' + sh.fragmentShader.replace('#include <map_fragment>', [
    '#ifdef USE_MAP',
    '  vec2 rlUv = mix(vUv, vec2(0.0, 0.5) + fract(vUv * vec2(40.0, 7.0)) * vec2(0.125, 0.25), vBark);',   // 16 号块 = 阔叶树皮
    '  vec4 sampledDiffuseColor = texture2D(map, rlUv);',
    '  diffuseColor *= sampledDiffuseColor;',
    '#endif'
  ].join('\n'));
}
// 树皮块号随树种变化：用材质上的自定义宏切换
function leafMaterial(amp, rate, key, barkTile) {
  var m = new THREE.MeshLambertMaterial({ map: F.atlas(), alphaTest: 0.38, side: THREE.DoubleSide, vertexColors: true });
  var bu = F.tileUV(barkTile || 16);
  m.onBeforeCompile = function (sh) {
    RL.windPatch(sh, amp, rate);
    RL.flutterPatch(sh);
    atlasPatch(sh);
    sh.fragmentShader = '#define ATMO_NORAYS\n' + sh.fragmentShader
      .replace('vec2(0.0, 0.5) + fract', 'vec2(' + bu[0].toFixed(5) + ', ' + bu[1].toFixed(5) + ') + fract')
      .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal = normal * faceDirection;', ''))
      .replace('#include <lights_fragment_end>', [
        '#include <lights_fragment_end>',
        '#if NUM_DIR_LIGHTS > 0 && !defined(ATMO_NOSUN)',
        '{ float shf = 1.0;',
        '#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0',
        '  { vec4 dsc = vDirectionalShadowCoord[ 0 ]; dsc.xyz /= dsc.w; if ( dsc.x > 0.0 && dsc.x < 1.0 && dsc.y > 0.0 && dsc.y < 1.0 && dsc.z < 1.0 ) shf = step( dsc.z - 0.003, unpackRGBAToDepth( texture2D( directionalShadowMap[ 0 ], dsc.xy ) ) ); }',
        '#endif',
        '  float bk = pow( max( dot( normalize( - vViewPosition ), directionalLights[ 0 ].direction ), 0.0 ), 3.0 );',
        '  reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[ 0 ].color * ( ( 0.06 + bk * 0.85 ) * shf ) * ( 1.0 - vBark ); }',
        '#endif'
      ].join('\n'));
  };
  m.customProgramCacheKey = function () { return 'rl-leaf-' + amp + '-' + rate + '-' + key + '-' + barkTile; };
  return m;
}
F.mats = function () {
  if (F._mats) return F._mats;
  F._initTiles();
  var m = {
    leaf: leafMaterial(0.011, 1.15, 'near', 16), leafBirch: leafMaterial(0.011, 1.15, 'near', 17), leafConifer: leafMaterial(0.011, 1.15, 'near', 19), leafDead: leafMaterial(0.011, 1.15, 'near', 20),
    far: leafMaterial(0.013, 0.9, 'far', 16),
    grass: leafMaterial(0.16, 1.6, 'grass', 16),
    shrub: leafMaterial(0.05, 1.4, 'shrub', 20)
  };
  var mkDepth = function (src, key) {
    var d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: F.atlas(), alphaTest: 0.42 });
    d.onBeforeCompile = function (sh) { RL.windPatch(sh, 0.011, 1.15); RL.flutterPatch(sh); atlasPatch(sh); };
    d.customProgramCacheKey = function () { return 'rl-depth-' + key; };
    return d;
  };
  m.depth = mkDepth(m.leaf, 'a'); m.depthConifer = mkDepth(m.leafConifer, 'c');
  return (F._mats = m);
};
F.barkMatFor = function (name) { var b = SP[name].bark; return b === 17 ? F.mats().leafBirch : b === 19 ? F.mats().leafConifer : (b === 20 ? F.mats().leafDead : F.mats().leaf); };

/* ---------- 布点 ---------- */
// o = { bounds:[x0,x1,z0,z1], road: fn(x,z)->{d, lat, i}, h: fn(x,z), ok: fn(x,z,d)->bool, p: fn(x,z,d)->0..1,
//       species:[{name, w, s:[min,max]}], near: 26, mid: 95, cell: 90, target: 1200, sun: fn(x,z,y) }
F.scatter = function (scene, o) {
  var r = G.rng(o.seed || 77), low = G.Quality.level === 'low', NOI = WIN.__noInst;
  var lists = {}, n = { near: 0, mid: 0, far: 0 }, tries = 0, b = o.bounds;
  var total = o.species.reduce(function (a, s) { return a + s.w; }, 0), tris = { near: 0, mid: 0, far: 0 };
  var nearK = low ? 0.55 : 1, midK = low ? 0.6 : 1;
  while (n.near + n.mid + n.far < o.target * (low ? 0.6 : 1) && tries++ < (o.tries || 260000)) {
    var x = b[0] + r() * (b[1] - b[0]), z = b[2] + r() * (b[3] - b[2]);
    var rd = o.road(x, z); if (!rd || rd.d < o.minD) continue;
    var d = rd.d;
    if (d > o.mid) { if (!o.far) continue; }
    var pr = o.p ? o.p(x, z, d) : 1; if (r() > pr) continue;
    if (o.ok && !o.ok(x, z, d)) continue;
    var pick = r() * total, sp = o.species[0], i;
    for (i = 0; i < o.species.length; i++) { pick -= o.species[i].w; if (pick <= 0) { sp = o.species[i]; break; } }
    var lod = d < o.near ? 0 : (d < o.mid ? 1 : 2);
    if (lod === 2 && !o.far) continue;
    if (lod === 0 && (n.near >= o.nearMax * nearK || sp.noNear)) lod = 1;      // 近景名额满了退到中景
    if (lod === 1 && n.mid >= o.midMax * midK) { lod = 2; if (!o.far) continue; }
    var H = sp.s[0] + r() * (sp.s[1] - sp.s[0]), y = o.h(x, z), v = (r() * 3) | 0;
    var sun = o.sun ? o.sun(x, z, y + H * 0.6) : 1, k = (0.62 + 0.38 * sun) * (0.9 + 0.2 * r()), warm = r();
    var col = new THREE.Color(k * (0.95 + 0.12 * warm), k, k * (1.0 - 0.08 * warm));
    var key = sp.name + '_' + v + '_' + lod;
    (lists[key] || (lists[key] = { list: [], sp: sp, lod: lod, v: v })).list.push([x, y - 0.05, z, r() * TAU, H, H, H, col]);
    n[lod === 0 ? 'near' : lod === 1 ? 'mid' : 'far']++;
  }
  var M = F.mats(), meshes = [];
  Object.keys(lists).forEach(function (key) {
    var L = lists[key], g = F.geo(L.sp.name, L.v, L.lod);
    tris[L.lod === 0 ? 'near' : L.lod === 1 ? 'mid' : 'far'] += g.index.count / 3 * L.list.length;
    var mat = L.lod === 2 ? M.far : F.barkMatFor(L.sp.name);
    RL.place(scene, g, mat, L.list, o.cell, L.lod < 2).forEach(function (msh) {
      msh.customDepthMaterial = SP[L.sp.name].bark === 19 ? M.depthConifer : M.depth;
      meshes.push(msh);
    });
  });
  F.stats = { near: n.near, mid: n.mid, far: n.far, tris: tris, meshes: meshes.length, tries: tries };
  return meshes;
};

/* ---------- 灌木 / 草布点 ---------- */
F.undergrowth = function (scene, o) {
  var r = G.rng(o.seed || 31), lists = {}, i, b = o.bounds, tries = 0, count = 0, low = G.Quality.level === 'low';
  var total = o.items.reduce(function (a, s) { return a + s.w; }, 0);
  while (count < o.target * (low ? 0.5 : 1) && tries++ < (o.tries || 200000)) {
    var x = b[0] + r() * (b[1] - b[0]), z = b[2] + r() * (b[3] - b[2]);
    var rd = o.road(x, z); if (!rd || rd.d < o.minD || rd.d > o.maxD) continue;
    if (o.p && r() > o.p(x, z, rd.d)) continue;
    if (o.ok && !o.ok(x, z, rd.d)) continue;
    var pick = r() * total, it = o.items[0];
    for (i = 0; i < o.items.length; i++) { pick -= o.items[i].w; if (pick <= 0) { it = o.items[i]; break; } }
    var v = (r() * 3) | 0, g = it.kind === 'grass' ? F.grassGeo(it.tile, v, it.w, it.h) : it.kind === 'yucca' ? F.yuccaGeo(v, r() < 0.3) : F.shrubGeo(it.name, v);
    var sc = it.s[0] + r() * (it.s[1] - it.s[0]), y = o.h(x, z), sun = o.sun ? o.sun(x, z, y + 0.4) : 1, k = (0.6 + 0.4 * sun) * (0.88 + 0.24 * r()), warm = r();
    var tc = it.tint || [1, 1, 1];
    var key = it.kind + '_' + (it.name || it.tile) + '_' + v;
    (lists[key] || (lists[key] = { list: [], g: g, it: it })).list.push([x, y, z, r() * TAU, sc, sc * (0.85 + 0.3 * r()), sc, new THREE.Color(k * (0.95 + 0.12 * warm) * tc[0], k * tc[1], k * (0.95 - 0.1 * warm) * tc[2])]);
    count++;
  }
  var M = F.mats();
  Object.keys(lists).forEach(function (key) { var L = lists[key]; RL.place(scene, L.g, L.it.kind === 'grass' ? M.grass : M.shrub, L.list, o.cell || 70, false); });
  F.ugStats = count;
  return count;
};
})();
