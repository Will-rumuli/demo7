/* ============================================================
 * game.canyon.js —— 赤岩峡谷（RED ROCK CANYON）拉力赛道
 * 荒漠峡谷：砂岩崖壁 + 砾石谷底 + 天然石拱 + 远景台地
 * 复用 game.mountain.js 暴露的 MT 工具（树卡/岩石/合批/贴图工厂），
 * 物理与玩法接口（surfaceAt / wallInner / groundY / bumpH）与山脊拉力一致。
 * ============================================================ */
(function () {
'use strict';
var TAU = Math.PI * 2, SS = G.SS, CL = G.CLAMP, LP = G.LERP, MT = G.MT;
var CN = G.CN = {};
var L0 = 1960;                                    // 名义圈长（里程关键帧基准）

// 路面类型权重顺序：[沥青, 碎石土路, 泥地, 沙地]
CN.SURF = {
  names: ['沥青', '碎石土路', '泥地', '沙地'],
  mu:    [1.00, 0.72, 0.58, 0.50],
  rr:    [0.015, 0.05, 0.09, 0.12],
  visc:  [0, 0.004, 0.018, 0.04],
  rough: [0.004, 0.026, 0.034, 0.022],
  dust:  [0, 0.6, 0.05, 1.0]
};
// 里程(m) -> 海拔(m)：起点台地 -> 峡谷下切 -> 谷底 -> 爬回台地
CN.KEYS = [[0, 150], [200, 148], [360, 138], [520, 124], [700, 108], [900, 96],
  [1100, 92], [1300, 98], [1480, 112], [1650, 128], [1800, 142], [1930, 150]];
// [里程, 沥青, 碎石土路, 泥地, 沙地]
CN.SKEYS = [[0, 1, 0, 0, 0], [140, 1, 0, 0, 0], [220, .72, .28, 0, 0], [380, .5, .5, 0, 0],
  [560, .68, .32, 0, 0], [760, .85, .15, 0, 0], [980, .6, .4, 0, 0], [1180, .8, .2, 0, 0],
  [1380, .55, .45, 0, 0], [1560, .75, .25, 0, 0], [1720, .9, .1, 0, 0], [1860, 1, 0, 0, 0], [1960, 1, 0, 0, 0]];
CN.ARCH_S = 250;                                  // 天然石拱里程

/* ---------- 通用插值 ---------- */
function bilin(arr, nx, ix, iz, fx, fz) {
  var a = arr[iz * nx + ix], b = arr[iz * nx + ix + 1], c = arr[(iz + 1) * nx + ix], d = arr[(iz + 1) * nx + ix + 1];
  return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
}
// 周期 Hermite 插值（首尾衔接）
function hermite(keys, L, s) {
  s = ((s % L) + L) % L;
  var n = keys.length, i = n - 1, k;
  for (k = 0; k < n; k++) if (keys[k][0] > s) { i = k - 1; break; }
  if (i < 0) i = n - 1;
  var S = function (j) { return keys[((j % n) + n) % n][0] + Math.floor(j / n) * L; };
  var Y = function (j) { return keys[((j % n) + n) % n][1]; };
  var s0 = S(i), h = S(i + 1) - s0, t = (s - s0) / h;
  var m0 = (Y(i + 1) - Y(i - 1)) / (S(i + 1) - S(i - 1)) * h, m1 = (Y(i + 2) - Y(i)) / (S(i + 2) - S(i)) * h;
  var t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * Y(i) + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * Y(i + 1) + (t3 - t2) * m1;
}
function lerpKeys(keys, L, s, out) {
  s = ((s % L) + L) % L;
  var n = keys.length, i = 0, k;
  for (k = 0; k < n - 1; k++) if (keys[k + 1][0] <= s) i = k + 1;
  var a = keys[i], b = i + 1 < n ? keys[i + 1] : [L + keys[0][0]].concat(keys[0].slice(1));
  var t = b[0] > a[0] ? (s - a[0]) / (b[0] - a[0]) : 0; t = t * t * (3 - 2 * t);
  for (k = 1; k < a.length; k++) out[k - 1] = LP(a[k], b[k], t);
}

/* ---------- 砂岩 / 风沙 PBR 贴图（可平铺） ---------- */
CN.rockTex = function () {
  if (CN._rt) return CN._rt;
  var rock = G.PBR.make('cnRock', 512, 512, 3.0, function (u, v, o, x, y) {
    var w = G.pFbm(u, v, 4, 3, 131), w2 = G.pFbm(u, v, 11, 4, 133);
    var band = v * 6.5 + w * 0.7 + w2 * 0.2, bi = Math.floor(band), bf = band - bi;      // 水平沉积层
    var tone = G.pHash(bi % 17, 5.1, 137), tone2 = G.pHash(bi % 7, 9.3, 139);
    var seam = G.SS(0.10, 0.0, bf) * 0.6 + G.SS(0.9, 1.0, bf) * 0.35;                   // 层间凹缝
    var grain = G.pNoise(u * 190, v * 190, 190, 190, 141), varn = G.pNoise(u * 46, v * 150, 46, 150, 143);
    var cr = 1 - Math.abs(G.pNoise(u * 19, v * 6, 19, 6, 145) * 2 - 1), crack = G.SS(0.985, 0.999, cr);
    var k = (0.80 + 0.30 * (w2 - 0.5) + 0.18 * (tone - 0.5) + 0.12 * (grain - 0.5)) * (1 - 0.14 * varn) * (1 - 0.32 * seam) * (1 - 0.55 * crack);
    var pale = SS(0.52, 0.86, tone2);                                                    // 浅色石膏/白砂岩夹层
    o.r = LP(0.53, 0.72, pale) * k; o.g = LP(0.37, 0.60, pale) * k; o.b = LP(0.28, 0.47, pale) * k;
    o.h = w * 0.5 + grain * 0.2 + bf * 0.18 - seam * 0.5 - crack * 0.6;
    o.ro = 0.93 - 0.08 * w + 0.05 * seam;
  });
  CN._rt = rock;
  return rock;
};
CN.sandTex = function () {
  if (CN._st) return CN._st;
  var sand = G.PBR.make('cnSand', 512, 512, 1.8, function (u, v, o, x, y) {
    var n = G.pFbm(u, v, 6, 4, 151), dune = G.pFbm(u, v, 3, 3, 153);
    var rip = Math.sin((v * 7 + dune * 3.2) * TAU) * 0.5 + 0.5;                         // 风纹
    var grain = G.pNoise(u * 220, v * 220, 220, 220, 155), px = G.pHash(x, y, 157);
    var k = 0.86 + 0.22 * (n - 0.5) + 0.10 * (grain - 0.5) + 0.06 * (px - 0.5);
    o.r = 0.66 * k; o.g = 0.55 * k; o.b = 0.41 * k;
    var peb = G.SS(0.80, 0.9, grain + n * 0.2);
    if (peb > 0) { o.r = LP(o.r, 0.56, peb * 0.6); o.g = LP(o.g, 0.50, peb * 0.6); o.b = LP(o.b, 0.42, peb * 0.6); }
    o.h = n * 0.4 + rip * 0.45 + grain * 0.15; o.ro = 0.95;
  });
  CN._st = sand;
  return sand;
};
/* ---------- 地形材质：世界空间三平面砂岩 + 大尺度色斑 ---------- */
CN.terrainMaterial = function () {
  var rt = CN.rockTex();
  var m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1.0, metalness: 0 });
  m.onBeforeCompile = function (sh) {
    sh.uniforms.tCn = { value: rt.map };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCW; varying vec3 vCN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCW = (modelMatrix * vec4(transformed, 1.0)).xyz; vCN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D tCn; varying vec3 vCW; varying vec3 vCN;')
      .replace('#include <map_fragment>', [
        'vec3 tn = normalize(vCN); vec3 tw = pow(abs(tn), vec3(3.5)); tw /= (tw.x + tw.y + tw.z);',
        'vec3 tc1 = texture2D(tCn, vCW.zy * 0.05).rgb, tc2 = texture2D(tCn, vCW.xz * 0.05).rgb, tc3 = texture2D(tCn, vCW.xy * 0.05).rgb;',
        'vec3 tcc = tc1 * tw.x + tc2 * tw.y + tc3 * tw.z;',
        'float macro = texture2D(tCn, vCW.xz * 0.0046 + vCW.y * 0.0013).g;',
        'float band = 0.88 + 0.17 * sin(vCW.y * 0.86 + macro * 9.0) + 0.05 * sin(vCW.y * 3.3 + macro * 4.0);',
        'diffuseColor.rgb *= tcc * band * (0.76 + 0.54 * macro) * 1.22;',
        'float sandW = smoothstep(0.55, 0.92, tn.y) * smoothstep(0.48, 0.8, macro);',
        'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.60, 0.44, 0.29) * (0.78 + 0.42 * macro), sandW * 0.42);'].join('\n'));
  };
  m.customProgramCacheKey = function () { return 'cn-terrain'; };
  return m;
};

/* ---------- 主构建 ---------- */
G.buildCanyon = function (scene, def, T, renderer) {
  var P = T.P, TAN = T.TAN, RIGHT = T.RIGHT, N = T.N, i, k, j;
  var half = def.roadHalf, SW = 1.7, Wc = half + SW;
  scene.fog = new THREE.FogExp2(0xd7ab7c, 0.00092);                       // 暖沙尘大气透视
  scene.traverse(function (o) {
    if (o.isHemisphereLight) { o.intensity = 1.55; o.color.setHex(0xd8c4a6); o.groundColor.setHex(0x7c5738); }
    if (o.isDirectionalLight) { o.intensity = 3.8; o.color.setHex(0xffd0a0); o.shadow.normalBias = 0.16; o.shadow.bias = -0.0004; o.shadow.camera.layers.enable(1); }
  });
  T.clouds = [];

  /* ---------- 里程 / 曲率 ---------- */
  var D = new Float32Array(N + 1);
  for (i = 0; i < N; i++) D[i + 1] = D[i] + P[(i + 1) % N].distanceTo(P[i]);
  var LEN = D[N], sc = L0 / LEN;
  var K = new Float32Array(N), Ks = new Float32Array(N);
  for (i = 0; i < N; i++) { var ta = TAN[i], tb = TAN[(i + 1) % N]; K[i] = (ta.z * tb.x - ta.x * tb.z) / Math.max(0.05, D[i + 1] - D[i]); }
  for (i = 0; i < N; i++) { var ssum = 0; for (k = -6; k <= 6; k++) ssum += K[(i + k + N) % N]; Ks[i] = ssum / 13; }
  T.D = D; T.K = Ks; T.len = LEN;
  var sn = function (idx) { return D[idx] * sc; };
  var idxAtN = function (s) { var lo = 0, hi = N; s = ((s % L0) + L0) % L0 / sc; while (hi - lo > 1) { var m = (lo + hi) >> 1; if (D[m] <= s) lo = m; else hi = m; } return lo; };
  T.idxAtN = idxAtN; T.sn = sn;

  /* ---------- 路面高程 ---------- */
  var roadY = new Float32Array(N);
  for (i = 0; i < N; i++) {
    var s = sn(i);
    var y = hermite(CN.KEYS, L0, s) + 0.55 * (G.vnoise(s * 0.014, 3.7) - 0.5) + 0.28 * (G.vnoise(s * 0.05, 9.3) - 0.5);
    y += 0.45 * Math.exp(-Math.pow((s - 620) / 10, 2)) + 0.40 * Math.exp(-Math.pow((s - 1440) / 12, 2));   // 小驼峰（自然小跳）
    roadY[i] = y; P[i].y = y;
  }
  T.roadY = roadY;

  /* ---------- 路面类型 ---------- */
  var surf = new Float32Array(N * 4), tmpS = [0, 0, 0, 0];
  for (i = 0; i < N; i++) {
    var s2 = sn(i); lerpKeys(CN.SKEYS, L0, s2, tmpS);
    var nz = G.vnoise(s2 * 0.04, 4.4);                                   // 砂石/泥斑块
    if (tmpS[1] > 0.2) { var mm = SS(0.5, 0.75, nz) * 0.6; tmpS[2] += tmpS[1] * mm; tmpS[1] *= 1 - mm; }
    if (tmpS[1] > 0.2) { var ms = SS(0.55, 0.8, G.vnoise(s2 * 0.06, 1.7)) * 0.5; tmpS[3] += tmpS[1] * ms; tmpS[1] *= 1 - ms; }
    var tot = tmpS[0] + tmpS[1] + tmpS[2] + tmpS[3] || 1;
    for (k = 0; k < 4; k++) surf[i * 4 + k] = tmpS[k] / tot;
  }
  var sp = { mu: 1, rr: 0.015, visc: 0, rough: 0.004, dust: 0, water: 0, name: '沥青', w0: 1, w1: 0, w2: 0, w3: 0, idx: 0 };
  var SF = CN.SURF;
  T.surfaceAt = function (idx, lat) {
    var w0 = surf[idx * 4], w1 = surf[idx * 4 + 1], w2 = surf[idx * 4 + 2], w3 = surf[idx * 4 + 3];
    var e = SS(half - 0.7, half + 0.6, Math.abs(lat)) * 0.8;             // 路肩砂石
    if (e > 0) { w1 += (w0 + w2 + w3) * e; w0 *= 1 - e; w2 *= 1 - e; w3 *= 1 - e; }
    sp.w0 = w0; sp.w1 = w1; sp.w2 = w2; sp.w3 = w3;
    sp.mu = w0 * SF.mu[0] + w1 * SF.mu[1] + w2 * SF.mu[2] + w3 * SF.mu[3];
    sp.rr = w0 * SF.rr[0] + w1 * SF.rr[1] + w2 * SF.rr[2] + w3 * SF.rr[3];
    sp.visc = w0 * SF.visc[0] + w1 * SF.visc[1] + w2 * SF.visc[2] + w3 * SF.visc[3];
    sp.rough = w0 * SF.rough[0] + w1 * SF.rough[1] + w2 * SF.rough[2] + w3 * SF.rough[3];
    sp.dust = w0 * SF.dust[0] + w1 * SF.dust[1] + w2 * SF.dust[2] + w3 * SF.dust[3];
    sp.water = 0;
    var best = 0, bw = w0; if (w1 > bw) { best = 1; bw = w1; } if (w2 > bw) { best = 2; bw = w2; } if (w3 > bw) { best = 3; }
    sp.name = SF.names[best]; sp.idx = best;
    return sp;
  };

  /* ---------- 路网空间索引 ---------- */
  var CG = 24, buckets = {};
  var bk = function (cx, cz) { return (cx + 4096) * 8192 + (cz + 4096); };
  for (i = 0; i < N; i += 2) { var kk = bk(Math.floor(P[i].x / CG), Math.floor(P[i].z / CG)); (buckets[kk] || (buckets[kk] = [])).push(i); }
  var NR = { i: 0, d: 1e9, lat: 0, y: 0, along: 0 };
  function nearest(x, z) {
    var cx = Math.floor(x / CG), cz = Math.floor(z / CG), bi = -1, bd = 1e18, a, b, q;
    for (a = -2; a <= 2; a++) for (b = -2; b <= 2; b++) {
      var l = buckets[bk(cx + a, cz + b)]; if (!l) continue;
      for (q = 0; q < l.length; q++) { var p = P[l[q]], dx = x - p.x, dz = z - p.z, dd = dx * dx + dz * dz; if (dd < bd) { bd = dd; bi = l[q]; } }
    }
    if (bi < 0) return null;
    var best = bi;
    for (var o = -1; o <= 1; o += 2) { var jj = (bi + o + N) % N, pj = P[jj], d2 = (x - pj.x) * (x - pj.x) + (z - pj.z) * (z - pj.z); if (d2 < bd) { bd = d2; best = jj; } }
    var r = RIGHT[best], t = TAN[best], p0 = P[best];
    NR.i = best; NR.lat = (x - p0.x) * r.x + (z - p0.z) * r.z;
    NR.along = (x - p0.x) * t.x + (z - p0.z) * t.z;
    NR.d = Math.abs(NR.along) < 1.4 ? Math.abs(NR.lat) : Math.sqrt(bd);
    var sl = (roadY[(best + 1) % N] - roadY[(best - 1 + N) % N]) / (D[Math.min(N, best + 1)] - D[Math.max(0, best - 1)] + 1e-6);
    NR.y = roadY[best] + NR.along * sl;
    return NR;
  }
  T.nearestSL = nearest;

  /* ---------- 粗场：到路距离 + 平滑路高 ---------- */
  var bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9, ymean = 0;
  for (i = 0; i < N; i++) { bx0 = Math.min(bx0, P[i].x); bx1 = Math.max(bx1, P[i].x); bz0 = Math.min(bz0, P[i].z); bz1 = Math.max(bz1, P[i].z); ymean += roadY[i] / N; }
  var FC = 32, fm = 900, fx0 = Math.floor((bx0 - fm) / FC) * FC, fz0 = Math.floor((bz0 - fm) / FC) * FC;
  var fnx = Math.ceil((bx1 + fm - fx0) / FC) + 2, fnz = Math.ceil((bz1 + fm - fz0) / FC) + 2;
  var DF = new Float32Array(fnx * fnz), RF = new Float32Array(fnx * fnz);
  var sub = []; for (i = 0; i < N; i += 5) sub.push(i);
  var SIG = 80, SIG2 = SIG * SIG;
  for (j = 0; j < fnz; j++) for (i = 0; i < fnx; i++) {
    var gx = fx0 + i * FC, gz = fz0 + j * FC, dmin = 1e18, sw = 0, sy = 0;
    for (k = 0; k < sub.length; k++) {
      var pp = P[sub[k]], ddx = gx - pp.x, ddz = gz - pp.z, d2 = ddx * ddx + ddz * ddz;
      if (d2 < dmin) dmin = d2;
      if (d2 < 9 * SIG2) { var w = Math.exp(-d2 / SIG2); sw += w; sy += w * roadY[sub[k]]; }
    }
    DF[j * fnx + i] = Math.sqrt(dmin);
    RF[j * fnx + i] = (sy + 0.0005 * ymean) / (sw + 0.0005);
  }
  var fieldAt = function (arr, x, z) {
    var u = (x - fx0) / FC, v = (z - fz0) / FC, ix = Math.max(0, Math.min(fnx - 2, Math.floor(u))), iz = Math.max(0, Math.min(fnz - 2, Math.floor(v)));
    return bilin(arr, fnx, ix, iz, CL(u - ix, 0, 1), CL(v - iz, 0, 1));
  };

  /* ---------- 峡谷地形高度 ---------- */
  var wStart = Wc + 1.5, lastRd = 999;
  // 大尺度崖壁场：高崖为主，少量支谷开口；不再整体衰减成矮沙丘
  function wallH(x, z) {
    var n = G.fbm(x * 0.0042 + 11, z * 0.0042 - 7, 4), m = G.fbm(x * 0.014 - 4, z * 0.014 + 9, 3);
    return CL(30 + 26 * n + 12 * (m - 0.5), 14, 64);
  }
  function terrainH(x, z) {
    var R = fieldAt(RF, x, z), dF = fieldAt(DF, x, z);
    var nr = dF < 55 ? nearest(x, z) : null;
    var d = nr ? nr.d : dF, R2 = nr ? nr.y : R;
    var H = wallH(x, z);
    if (nr) {
      var side = nr.lat >= 0 ? 1 : -1, sN = sn(nr.i);
      var gap = G.fbm(sN * 0.0055 + (side > 0 ? 3.1 : 7.7), side * 2.3, 3);
      H *= 0.55 + 0.65 * SS(0.28, 0.60, gap);                            // 支谷开口：崖壁仍是高崖，只后退/断开
    }
    var run = 5.2 + 7.5 * G.vnoise(x * 0.01 + 3, z * 0.01 - 5);          // 更陡的崖壁（5~13m 水平距离抬到崖顶）
    var t = SS(wStart, wStart + run, d);
    var tt = Math.pow(t, 0.58);
    var terr = Math.floor(tt * 4 + 0.20 * G.vnoise(x * 0.06, z * 0.06)) / 4;   // 层理台阶
    var wall = H * (0.22 * tt + 0.78 * terr);
    wall *= 1 + 0.10 * (G.vnoise(x * 0.075 + 5, z * 0.075 - 2) - 0.5);   // 崖面竖向冲沟
    var floorH = R2 + 0.55 * (G.vnoise(x * 0.02 + 7, z * 0.02 - 3) - 0.5) * 2 + 0.35 * (G.fbm(x * 0.09, z * 0.09, 2) - 0.5);
    var h = floorH + wall;
    h += SS(220, 620, d) * (92 * Math.max(0, G.fbm(x * 0.0018 + 23, z * 0.0018 - 11, 3) - 0.34) + 16 * (G.vnoise(x * 0.004, z * 0.004) - 0.5));   // 远景平顶山/台地
    h += 0.7 * SS(wStart + 1, wStart + 7, d) * (G.vnoise(x * 0.16, z * 0.16) - 0.5);    // 崖脚砾石堆
    if (nr) {
      var wc = 1 - SS(wStart - 0.8, wStart + 2.2, nr.d);                 // 路面走廊压平
      if (wc > 0) h = LP(h, nr.y - 0.02, wc);
    }
    lastRd = d;
    return h;
  }

  /* ---------- 网格：内圈高精度 + 外圈粗（远景） ---------- */
  var IC = 6, MG = 300;
  var ix0 = Math.floor((bx0 - MG) / IC) * IC, ix1 = Math.ceil((bx1 + MG) / IC) * IC;
  var iz0 = Math.floor((bz0 - MG) / IC) * IC, iz1 = Math.ceil((bz1 + MG) / IC) * IC;
  var inx = Math.round((ix1 - ix0) / IC) + 1, inz = Math.round((iz1 - iz0) / IC) + 1;
  var OC = 68, ohalf = 2300;
  var onx = Math.round(2 * ohalf / OC) + 1, onz = onx, ox0 = -ohalf, oz0 = -ohalf;
  var OG = new Float32Array(onx * onz);
  for (j = 0; j < onz; j++) for (i = 0; i < onx; i++) OG[j * onx + i] = terrainH(ox0 + i * OC, oz0 + j * OC);
  var coarseH = function (x, z) {
    var u = (x - ox0) / OC, v = (z - oz0) / OC, a = Math.max(0, Math.min(onx - 2, Math.floor(u))), b = Math.max(0, Math.min(onz - 2, Math.floor(v)));
    return bilin(OG, onx, a, b, CL(u - a, 0, 1), CL(v - b, 0, 1));
  };
  var HG = new Float32Array(inx * inz), RD = new Float32Array(inx * inz);
  for (j = 0; j < inz; j++) for (i = 0; i < inx; i++) {
    var wx = ix0 + i * IC, wz = iz0 + j * IC, hh = terrainH(wx, wz);
    RD[j * inx + i] = lastRd;
    var edge = Math.min(wx - ix0, ix1 - wx, wz - iz0, iz1 - wz), we = 1 - SS(0, 150, edge);
    if (we > 0) hh = LP(hh, coarseH(wx, wz), we);
    HG[j * inx + i] = hh;
  }
  var HG2 = new Float32Array(HG);
  for (j = 1; j < inz - 1; j++) for (i = 1; i < inx - 1; i++) {
    var gxs = (HG[j * inx + i + 1] - HG[j * inx + i - 1]) / (2 * IC), gzs = (HG[(j + 1) * inx + i] - HG[(j - 1) * inx + i]) / (2 * IC), slope = Math.sqrt(gxs * gxs + gzs * gzs);
    var rdn = RD[j * inx + i], keep = SS(Wc + 2.5, Wc + 9, rdn);
    var amp = (2.4 * SS(0.55, 1.2, slope) + 0.3 * SS(0.15, 0.5, slope)) * keep;
    if (amp > 0.02) { var wxp = ix0 + i * IC, wzp = iz0 + j * IC; HG2[j * inx + i] += amp * ((G.vnoise(wxp * 0.09, wzp * 0.09) - 0.5) * 2 + (G.vnoise(wxp * 0.2 + 7, wzp * 0.2) - 0.5)); }
  }
  var hInner = function (x, z) {
    var u = (x - ix0) / IC, v = (z - iz0) / IC;
    if (u < 0 || v < 0 || u > inx - 1.001 || v > inz - 1.001) return coarseH(x, z);
    var a = Math.floor(u), b = Math.floor(v);
    return bilin(HG2, inx, a, b, u - a, v - b);
  };
  T.terrainHeight = hInner;

  /* ---------- 日照烘焙（低角度夕阳 -> 崖壁长影，压到路面与地形顶点色） ---------- */
  var SUN = G.SUN_DIR, sH = Math.hypot(SUN.x, SUN.z), sdx = SUN.x / sH, sdz = SUN.z / sH, tanEl = SUN.y / sH;
  function sunAt(x, z, h0) {
    var t = 5, occ = 0;
    for (var n = 0; n < 110 && t < 620; n++) {
      var hp = hInner(x + sdx * t, z + sdz * t), o = (hp - (h0 + t * tanEl)) / (5 + 0.06 * t);
      if (o > occ) { occ = o; if (occ >= 1) break; }
      t += 4 + t * 0.055;
    }
    return 1 - CL(occ, 0, 1);
  }
  T.sunAt = sunAt;

  function terColor(x, z, h, slope, rd, sun) {
    var f = G.fbm(x * 0.006 + 3, z * 0.006 - 9, 4), f2 = G.vnoise(x * 0.05, z * 0.05);
    var rock = CL(SS(0.55, 1.05, slope + (f2 - 0.5) * 0.35) + 0.25 * (1 - SS(10, 40, rd)), 0, 1);
    var strata = 0.5 + 0.5 * Math.sin(h * 0.52 + f * 4.0);
    var cr = LP(1.02, 0.78, rock), cg = LP(0.79, 0.42, rock), cb = LP(0.56, 0.26, rock);
    var pale = rock * SS(0.55, 0.85, strata) * 0.6;                       // 浅色砂岩层
    cr = LP(cr, 1.18, pale); cg = LP(cg, 0.93, pale); cb = LP(cb, 0.70, pale);
    var v = (0.88 + 0.24 * (f2 - 0.5)) * (0.60 + 0.40 * sun);
    return [cr * v, cg * v, cb * v];
  }

  var terrMat = CN.terrainMaterial();
  function buildTerrain(nx, nz, x0, z0, cell, H, RDa, skipHole, far) {
    var cnt = nx * nz, pos = new Float32Array(cnt * 3), nor = new Float32Array(cnt * 3), col = new Float32Array(cnt * 3);
    var hs = function (a, b) { return H[Math.max(0, Math.min(nz - 1, b)) * nx + Math.max(0, Math.min(nx - 1, a))]; };
    for (var b = 0; b < nz; b++) for (var a = 0; a < nx; a++) {
      var o = b * nx + a, x = x0 + a * cell, z = z0 + b * cell, h = H[o];
      var gx2 = (hs(a + 1, b) - hs(a - 1, b)) / (2 * cell), gz2 = (hs(a, b + 1) - hs(a, b - 1)) / (2 * cell);
      var nl = 1 / Math.sqrt(gx2 * gx2 + 1 + gz2 * gz2);
      pos[o * 3] = x; pos[o * 3 + 1] = h; pos[o * 3 + 2] = z;
      nor[o * 3] = -gx2 * nl; nor[o * 3 + 1] = nl; nor[o * 3 + 2] = -gz2 * nl;
      var rd = RDa ? RDa[o] : 99, sun = far ? 0.9 : (rd < 260 ? sunAt(x, z, h + 0.5) : 0.86);
      var c = terColor(x, z, h, Math.sqrt(gx2 * gx2 + gz2 * gz2), rd, sun);
      col[o * 3] = c[0]; col[o * 3 + 1] = c[1]; col[o * 3 + 2] = c[2];
    }
    var idx = [];
    for (b = 0; b < nz - 1; b++) for (a = 0; a < nx - 1; a++) {
      if (skipHole) { var cx = x0 + a * cell, cz = z0 + b * cell; if (cx >= ix0 - 1e-3 && cx + cell <= ix1 + 1e-3 && cz >= iz0 - 1e-3 && cz + cell <= iz1 + 1e-3) continue; }
      var i0 = b * nx + a, i1 = i0 + 1, i2 = i0 + nx, i3 = i2 + 1;
      idx.push(i0, i2, i1, i1, i2, i3);
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }
  var tInner = new THREE.Mesh(buildTerrain(inx, inz, ix0, iz0, IC, HG2, RD, false, false), terrMat);
  tInner.receiveShadow = true; scene.add(tInner);
  var tOuter = new THREE.Mesh(buildTerrain(onx, onz, ox0, oz0, OC, OG, null, true, true), terrMat);
  tOuter.receiveShadow = true; tOuter.frustumCulled = false; scene.add(tOuter);

  /* ---------- 路面 / 路肩（顶点色烘焙日影） ---------- */
  function strip(aLat, bLat, yOff, mat, uA, uB, vScale, tintRoad) {
    var verts = [], uvs = [], cols = [], idx = [], dist = 0;
    for (var m = 0; m <= N; m++) {
      var q = m % N, p = P[q], r = RIGHT[q];
      if (m > 0) dist += P[m % N].distanceTo(P[(m - 1) % N]);
      var ax = p.x + r.x * aLat, az = p.z + r.z * aLat, bx = p.x + r.x * bLat, bz = p.z + r.z * bLat;
      var ay = p.y + yOff, by = p.y + yOff;
      verts.push(ax, ay, az, bx, by, bz);
      uvs.push(uA, dist * vScale, uB, dist * vScale);
      var s0 = 0.56 + 0.44 * sunAt(ax, az, ay + 0.4), s1 = 0.56 + 0.44 * sunAt(bx, bz, by + 0.4);
      var r0 = s0, g0 = s0, b0 = s0, r1 = s1, g1 = s1, b1 = s1;
      if (tintRoad) {                                                     // 砂石/泥地路段：偏暖褐色的尘土罩染；整体压暗成旧沥青
        var br = surf[q * 4 + 1] * 0.30 + surf[q * 4 + 2] * 0.55 + surf[q * 4 + 3] * 0.85;
        var kr = 0.82 * (1 + 0.16 * br), kg = 0.82 * (1 - 0.05 * br), kb = 0.82 * (1 - 0.26 * br);
        r0 = s0 * kr; g0 = s0 * kg; b0 = s0 * kb; r1 = s1 * kr; g1 = s1 * kg; b1 = s1 * kb;
      }
      cols.push(r0, g0, b0, r1, g1, b1);
    }
    for (m = 0; m < N; m++) { var a2 = m * 2; idx.push(a2, a2 + 2, a2 + 1, a2 + 1, a2 + 2, a2 + 3); }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    g.setIndex(idx); g.computeVertexNormals();
    var mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  }
  var rt = CN.rockTex(), st = CN.sandTex();
  var roadMat;
  if (G.RL && G.RL.GR) roadMat = G.RL.GR.roadMat().mat;                  // 程序化骨料沥青（6m 周期）
  else roadMat = new THREE.MeshStandardMaterial({ color: 0x3f3c37, roughness: 0.94, metalness: 0, vertexColors: true });
  strip(-half, half, 0.02, roadMat, -half / 9, half / 9, 1 / 9, true);
  var shMat = new THREE.MeshStandardMaterial({ map: st.map, normalMap: st.normalMap, roughness: 0.98, metalness: 0, vertexColors: true });
  var shMat2 = shMat.clone(); shMat2.map = shMat.map; shMat2.normalMap = shMat.normalMap;
  strip(half, Wc, -0.03, shMat, half / 7, Wc / 7, 1 / 7);
  strip(-Wc, -half, -0.03, shMat2, -Wc / 7, -half / 7, 1 / 7);

  /* ---------- 起跑门架 + 格子线 + 石拱 ---------- */
  var startP = P[idxAtN(6)], startR = RIGHT[idxAtN(6)], startT = TAN[idxAtN(6)];
  var gate = new THREE.Group();
  gate.position.set(startP.x, startP.y, startP.z);
  gate.rotation.y = Math.atan2(startT.x, startT.z);
  var steel = new THREE.MeshStandardMaterial({ color: 0x3c3f42, roughness: 0.55, metalness: 0.7 });
  var towerG = new THREE.BoxGeometry(0.55, 7.4, 0.55);
  var t1 = new THREE.Mesh(towerG, steel), t2 = new THREE.Mesh(towerG, steel);
  t1.position.set(half + 1.5, 3.7, 0); t2.position.set(-half - 1.5, 3.7, 0);
  var beam = new THREE.Mesh(new THREE.BoxGeometry(2 * (half + 1.8), 0.55, 0.6), steel);
  beam.position.y = 7.15;
  var cvb = document.createElement('canvas'); cvb.width = 512; cvb.height = 128;
  var gb = cvb.getContext('2d');
  gb.fillStyle = '#2a1d16'; gb.fillRect(0, 0, 512, 128);
  gb.strokeStyle = '#ffb347'; gb.lineWidth = 5; gb.strokeRect(7, 7, 498, 114);
  gb.fillStyle = '#ffcf7a'; gb.font = '900 44px PingFang SC, sans-serif'; gb.textAlign = 'center'; gb.textBaseline = 'middle';
  gb.fillText('RED ROCK CANYON', 256, 50);
  gb.fillStyle = '#d8a86a'; gb.font = '600 26px PingFang SC, sans-serif';
  gb.fillText('赤 岩 峡 谷', 256, 96);
  var btex = new THREE.CanvasTexture(cvb); btex.encoding = THREE.sRGBEncoding;
  var banner = new THREE.Mesh(new THREE.PlaneGeometry(2 * (half + 0.6), 1.9), new THREE.MeshBasicMaterial({ map: btex, side: THREE.DoubleSide }));
  banner.position.y = 6.05;
  gate.add(t1, t2, beam, banner);
  scene.add(gate);
  var ck = new THREE.Mesh(new THREE.PlaneGeometry(2 * half, 1.3), new THREE.MeshBasicMaterial({ map: G.Tex.checker(), side: THREE.DoubleSide }));
  ck.rotation.x = -Math.PI / 2; ck.rotation.z = -Math.atan2(startT.x, startT.z);
  ck.position.set(P[0].x, P[0].y + 0.035, P[0].z);
  scene.add(ck);
  // 天然石拱：半环砂岩跨越路面
  var ai = idxAtN(CN.ARCH_S), ap = P[ai], ar = TAN[ai];
  var aMat = new THREE.MeshStandardMaterial({ map: rt.map, normalMap: rt.normalMap, roughness: 0.92, metalness: 0 });
  aMat.map = rt.map.clone(); aMat.map.needsUpdate = true; aMat.map.repeat.set(4, 2);
  aMat.normalMap = rt.normalMap.clone(); aMat.normalMap.needsUpdate = true; aMat.normalMap.repeat.set(4, 2);
  var arch = new THREE.Mesh(new THREE.TorusGeometry(15.5, 5.3, 10, 26, Math.PI), aMat);
  arch.position.set(ap.x, ap.y + 0.2, ap.z);
  arch.rotation.y = Math.atan2(ar.x, ar.z);
  arch.castShadow = true; arch.receiveShadow = true;
  scene.add(arch);
  // 拱脚碎石堆
  for (var zz = -1; zz <= 1; zz += 2) {
    var gg = new THREE.Mesh(MT.rockVariant(70 + zz, 5, 2, 0.8, 1), MT.rockMaterial(rt));
    gg.position.set(ap.x + RIGHT[ai].x * (16 * zz), ap.y - 1.2, ap.z + RIGHT[ai].z * (16 * zz));
    gg.scale.set(8.0, 6.4, 8.0);
    gg.castShadow = true; gg.receiveShadow = true;
    scene.add(gg);
  }

  /* ---------- 岩石 / 路桩 ---------- */
  var rr = G.rng(9137), rcg = new THREE.Color();
  var rocks = [], posts = [];
  for (var sr = 0; sr < L0; sr += 5.5) {
    if (rr() < 0.45) continue;
    var qi = idxAtN(sr), sd = rr() < 0.5 ? -1 : 1, lat = sd * (half + 3.0 + rr() * 11);
    var rx = P[qi].x + RIGHT[qi].x * lat, rz = P[qi].z + RIGHT[qi].z * lat;
    var ry = hInner(rx, rz), rs = 0.5 + Math.pow(rr(), 2.2) * 2.7;
    var rsun = sunAt(rx, rz, ry + rs * 0.5), rk = 0.60 + rr() * 0.32;
    rcg.setRGB(rk * 1.06, rk * 0.95, rk * 0.86).multiplyScalar(0.5 + 0.5 * rsun);
    rocks.push([rx, ry - rs * 0.28, rz, rr() * TAU, rs * (0.8 + rr() * 0.5), rs * (0.7 + rr() * 0.5), rs * (0.8 + rr() * 0.5), rcg.clone()]);
  }
  for (var sb = 0; sb < L0; sb += 47) {                                  // 崖脚大岩块
    var qb = idxAtN(sb), sdb = rr() < 0.5 ? -1 : 1, ltb = sdb * (half + 4 + rr() * 9);
    var bxp = P[qb].x + RIGHT[qb].x * ltb, bzp = P[qb].z + RIGHT[qb].z * ltb;
    var byp = hInner(bxp, bzp), bs2 = 2.8 + rr() * 3.6;
    var bsun = sunAt(bxp, bzp, byp + bs2 * 0.5), bk2 = 0.62 + rr() * 0.26;
    rcg.setRGB(bk2 * 1.08, bk2 * 0.94, bk2 * 0.84).multiplyScalar(0.5 + 0.5 * bsun);
    rocks.push([bxp, byp - bs2 * 0.3, bzp, rr() * TAU, bs2, bs2 * (0.7 + rr() * 0.4), bs2, rcg.clone()]);
  }
  for (var sp2 = 0; sp2 < L0; sp2 += 26) {                               // 路缘反光桩
    for (var sd2 = -1; sd2 <= 1; sd2 += 2) {
      var qp = idxAtN(sp2), ltp = sd2 * (Wc + 0.35);
      var ppx = P[qp].x + RIGHT[qp].x * ltp, ppz = P[qp].z + RIGHT[qp].z * ltp;
      posts.push([ppx, P[qp].y + 0.45, ppz, 0, 1, 1, 1, new THREE.Color(0.85, 0.82, 0.74)]);
    }
  }
  var rockMat = MT.rockMaterial(rt);
  MT.chunksVar(scene, [MT.rockVariant(11, 5, 3, 0.8, 1), MT.rockVariant(27, 4, 3, 0.9, 1),
    MT.rockVariant(43, 6, 3, 0.7, 1), MT.rockVariant(59, 5, 2, 1.0, 1)], rockMat, rocks, 90, true, 14);
  /* ---------- 荒漠植被：刺柏 / 矮松 / 三叶杨 + 鼠尾草 / 丝兰 / 干草 ---------- */
  if (G.RL && G.RL.F) {
    var F = G.RL.F;
    var vb = [bx0 - 170, bx1 + 170, bz0 - 170, bz1 + 170];
    var vegRoad = function (x, z) {
      var nr = nearest(x, z);                                            // 近处精确距离，远处用粗场
      if (nr) return { d: nr.d, lat: nr.lat, i: nr.i };
      var d = fieldAt(DF, x, z);
      return d < 150 ? { d: d, lat: 0, i: 0 } : null;
    };
    var slopeAt = function (x, z) {
      var e = 3.5;
      return Math.hypot(hInner(x + e, z) - hInner(x - e, z), hInner(x, z + e) - hInner(x, z - e)) / (2 * e);
    };
    var vegSun = function (x, z, y) { return sunAt(x, z, y); };
    F.scatter(scene, {
      bounds: vb, road: vegRoad, h: hInner, minD: Wc + 2.4, sun: vegSun,
      ok: function (x, z, d) { return slopeAt(x, z) < (d < 26 ? 0.85 : 1.25); },   // 崖壁陡面不长树
      p: function (x, z) { return 0.30 + 0.55 * SS(0.18, 0.62, G.fbm(x * 0.011 + 5, z * 0.011 - 3, 3)); },
      species: [
        { name: 'juniper', w: 4, s: [3.2, 7.0] },
        { name: 'pinyon', w: 3, s: [3.8, 7.6] },
        { name: 'cotton', w: 1, s: [6.5, 10.5] }
      ],
      near: 30, mid: 105, far: true, nearMax: 20, midMax: 44,
      cell: 100, target: 300, tries: 220000, seed: 41
    });
    F.undergrowth(scene, {
      bounds: vb, road: vegRoad, h: hInner, minD: Wc + 0.4, maxD: Wc + 15, sun: vegSun,
      ok: function (x, z) { return slopeAt(x, z) < 1.45; },               // 只种在崖脚缓坡/台地，避免贴在陡壁上
      p: function (x, z) { return 0.55 + 0.4 * SS(0.15, 0.6, G.fbm(x * 0.03 - 7, z * 0.03 + 2, 2)); },
      target: 1100, tries: 220000, cell: 80, seed: 55,
      items: [
        { kind: 'shrub', name: 'sage', w: 3, s: [0.55, 1.15], tint: [0.92, 0.98, 0.86] },
        { kind: 'shrub', name: 'juniperBush', w: 2, s: [0.45, 0.95], tint: [0.86, 0.94, 0.84] },
        { kind: 'yucca', w: 1.4, s: [0.7, 1.25], tint: [1.0, 1.0, 0.9] },
        { kind: 'grass', tile: 12, w: 1.15, h: 0.42, s: [0.5, 1.05], tint: [1.06, 0.96, 0.66] },
        { kind: 'grass', tile: 5, w: 1.0, h: 0.38, s: [0.5, 1.0], tint: [1.02, 0.94, 0.7] }
      ]
    });
  }
  var postMat = new THREE.MeshStandardMaterial({ color: 0xd9d3c4, roughness: 0.65, metalness: 0.1 });
  MT.chunks(scene, new THREE.BoxGeometry(0.12, 0.9, 0.12), postMat, posts, 110, false, 0);

  /* ---------- 远景台地（平顶山） ---------- */
  var mesaMat = new THREE.MeshStandardMaterial({ map: rt.map.clone(), normalMap: rt.normalMap.clone(), roughness: 0.95, metalness: 0 });
  mesaMat.map.needsUpdate = true; mesaMat.map.repeat.set(8, 4);
  mesaMat.normalMap.needsUpdate = true; mesaMat.normalMap.repeat.set(8, 4);
  function mesaGeo(seed, rad, hgt) {
    var g = new THREE.CylinderGeometry(rad * 0.8, rad, hgt, 22, 5), p = g.attributes.position, v = new THREE.Vector3();
    for (var m = 0; m < p.count; m++) {
      v.fromBufferAttribute(p, m);
      var ang = Math.atan2(v.z, v.x), rd2 = Math.hypot(v.x, v.z);
      if (rd2 > 0.01) {
        var kk2 = 1 + 0.13 * (G.fbm(Math.cos(ang) * 2.4 + seed, Math.sin(ang) * 2.4 - seed, 3) - 0.5) * 2 + 0.05 * (G.vnoise(v.y * 0.05 + seed, ang * 3) - 0.5);
        p.setXYZ(m, v.x * kk2, v.y, v.z * kk2);
      }
    }
    g.computeVertexNormals();
    return g;
  }
  var mesaSeed = G.rng(3041);
  [[-980, -520, 300, 210], [-1180, 380, 340, 250], [1120, -760, 300, 190], [1260, 260, 320, 230],
    [260, -1180, 280, 170], [-300, 1120, 300, 220], [980, 980, 240, 160]].forEach(function (mp, mi) {
    var mg = mesaGeo(mi * 13 + 5, mp[2], mp[3]);
    var mm2 = new THREE.Mesh(mg, mesaMat);
    mm2.position.set(mp[0], hInner(mp[0], mp[1]) - mp[3] * 0.22, mp[1]);
    mm2.rotation.y = mesaSeed() * TAU;
    scene.add(mm2);
  });

  /* ===== 物理/玩法接口 ===== */
  T.railOff = half + 1.15;
  T.wallInner = function () { return half + 1.15; };
  T.innerL = T.innerR = null;
  T.groundY = function (x, z, idx) {
    var p = P[idx], t = TAN[idx], along = (x - p.x) * t.x + (z - p.z) * t.z, a = (idx + 1) % N, b = (idx - 1 + N) % N;
    return roadY[idx] + along * (roadY[a] - roadY[b]) / (D[Math.min(N, idx + 1)] - D[Math.max(0, idx - 1)] + 1e-6);
  };
  T.sAt = function (x, z, idx) { var p = P[idx], t = TAN[idx]; return D[idx] + (x - p.x) * t.x + (z - p.z) * t.z; };
  T.bumpH = function (s, lat, sp2, kk) {
    var a = G.vnoise(s * 0.9 + lat * 0.35, lat * 0.5 + 7.7) - 0.5, b = G.vnoise(s * 2.6 + 3.1, lat * 1.4 + 1.3) - 0.5, c2 = G.vnoise(s * 0.25 + 9.0, lat * 0.2) - 0.5;
    return (a * 1.0 + b * 0.55 + c2 * 1.3) * sp2.rough * 2.0 * kk;
  };
  T.jump = { s0: 1e9 };
  T.landmarks = T.landmarks || {};
  return T;
};

})();
