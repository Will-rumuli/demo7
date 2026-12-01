/* ============================================================
 * game.vehicle.js —— 车辆物理（从 play.js 拆出，便于独立仿真回归）
 * 车身坐标系纵/侧速度 + 街机式漂移（控制滑移角、集气、出弯喷射）
 * 抓地力随路面（沥青/碎石/泥地/沙地/涉水）变化，带纵向载荷转移与渐进推头。
 * ============================================================ */
(function () {
'use strict';
var WIN = GameGlobal;
var THREE = WIN.THREE, G = WIN.G;

G.wrapAngle = function (a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
G.Vehicle = function (meta, dims) {
  this.meta = meta;
  this.dims = dims || { w: 1.9, l: 4.6 };
  this.pos = new THREE.Vector3();
  this.heading = 0;
  this.vLong = 0; this.vLat = 0;                  // 车身前后/左右速度 (m/s)
  this.steerAngle = 0;
  this.idx = 0; this.lat = 0; this.prevIdx = 0;
  this.pitch = 0; this.slope = 0;
  this.hitCooldown = 0; this.shake = 0;
  this.slip = 0; this.drifting = false;
  this.driftDir = 0; this.driftT = 0; this.charge = 0; this.boostT = 0; this.recoverT = 0;
  this.nitro = 0;                                 // 已储存的氮气次数（最多 1 次，需手动释放）
  this.dust = 0; this.wet = 0; this.sIdx = 0; this.sw0 = 1;   // 拉力路面：扬尘/涉水/路面类型/抓地
  this.skid = 0; this.event = null;               // event: 'nitroReady' | 'nitroFire' | 'hit' | 'land'
  // 拉力垂向：贴地高度 / 垂直速度 / 腾空状态 / 落地压缩
  this.gy = 0; this.vy = 0; this.air = false; this.airT = 0; this.yawLast = 0;
  this.rideZ = 0; this.slopeAlong = 0;
  this.axS = 0;                                   // 纵向加速度（平滑值，用于载荷转移）
};
G.Vehicle.prototype = {
  reset: function (track) {
    var P = track.P, TAN = track.TAN;
    // 发车格位于起跑线后方（约 10m）；圈数判定有 8s 保护，起步越线不计圈
    var s = (track.N - Math.round(10 / (track.totalLen / track.N)) + track.N) % track.N;
    this.idx = this.prevIdx = s;
    this.pos.copy(P[s]);
    if (track.def && track.def.theme === 'harbor') this.pos.addScaledVector(track.RIGHT[s], -2.7);
    this.pos.y = P[s].y;
    this.heading = Math.atan2(TAN[s].x, TAN[s].z);
    this.vLong = 0; this.vLat = 0; this.steerAngle = 0;
    this.hitCooldown = 0; this.shake = 0; this.slip = 0; this.skid = 0;
    this.drifting = false; this.charge = 0; this.nitro = 0; this.boostT = 0; this.recoverT = 0; this.driftT = 0; this.event = null;
    this.dust = 0; this.wet = 0; this.sIdx = 0; this.sw0 = 1;
    this.gy = this.pos.y; this.vy = 0; this.air = false; this.airT = 0; this.yawLast = 0;
    this.rideZ = 0; this.slopeAlong = 0; this.pitch = 0; this.axS = 0;
  },
  _endDrift: function () {
    // 漂移结束不再自动喷射：集气进度保留，满格后转成一次手动氮气
    this.drifting = false; this.recoverT = 0.4;
  },
  // 手动释放氮气（QQ 飞车式）：无存量时返回 false
  useNitro: function () {
    if (this.nitro <= 0) return false;
    this.nitro = 0;
    this.boostT = Math.max(this.boostT, 1.7);
    this.vLong += 3.5;
    this.event = 'nitroFire';
    // 释放后，之前因上限卡在满格的集气立即转化为下一次机会
    if (this.charge >= 1) { this.charge = 0; this.nitro = 1; }
    return true;
  },
  step: function (dt, input, track) {
    var m = this.meta;
    var spd = Math.hypot(this.vLong, this.vLat);
    var speed01 = G.CLAMP(spd / m.vmax, 0, 1);
    var boosting = this.boostT > 0;
    if (boosting) this.boostT -= dt;
    if (this.recoverT > 0) this.recoverT -= dt;

    // 当前路面：抓地系数（沥青 1.0 -> 沙地 0.5），驱动/制动/横摆都受它影响
    var sfc = track.surfaceAt ? track.surfaceAt(this.idx, this.lat) : null;
    var mu = sfc ? G.CLAMP(sfc.mu, 0.35, 1.05) : 1;

    // --- 转向：高速时减小最大转角（稳定性） ---
    var maxSteer = m.steerMax / (1 + speed01 * 2.1);
    this.steerAngle = G.DAMP(this.steerAngle, input.steer * maxSteer, 14.5, dt);

    // --- 漂移状态机：行驶中按住漂移键并打方向 -> 进入；松键/太慢 -> 退出并喷射 ---
    if (!this.drifting) {
      if (!this.air && input.handbrake && this.vLong > 14 && Math.abs(input.steer) > 0.15) {
        // 进入漂移不清空已集的气：跨多次漂移累计，只有转化/复位才归零
        this.drifting = true; this.driftDir = input.steer > 0 ? 1 : -1; this.driftT = 0;
      }
    } else {
      this.driftT += dt;
      if (!input.handbrake || this.vLong < 9) this._endDrift();
    }

    var vmaxNow = m.vmax * (boosting ? 1.16 : 1);
    var heading = this.heading, yawRate = 0, vLong0 = this.vLong;
    if (this.air) {
      // 腾空：没有牵引力和转向，保持惯性飞行（轻微风阻）
      yawRate = this.yawLast * 0.992;
      this.vLong -= Math.sign(this.vLong) * Math.min(Math.abs(this.vLong), 0.0006 * this.vLong * this.vLong * dt);
      this.skid = G.DAMP(this.skid, 0, 8, dt);
    } else if (this.drifting) {
      var dir = this.driftDir, into = input.steer * dir;      // into：-1 反打 .. +1 进弯打满
      var k = G.CLAMP(this.driftT / 0.28, 0, 1); k = k * k * (3 - 2 * k);
      var S = spd;
      // 漂移横摆角速度：进弯打满时约 1.65 rad/s（95°/s）；低抓地路面甩尾更慢更难控
      var omega = dir * (0.95 + 0.62 * into) * G.CLAMP(S / 24, 0.55, 1.05) * (0.74 + 0.26 * mu);
      if (input.throttle > 0) S += m.accel * 0.55 * (1 - G.CLAMP(S / vmaxNow, 0, 1)) * (boosting ? 1.9 : 1) * dt;
      if (input.brake > 0) S -= m.brakeForce * 0.6 * dt;
      S -= (0.7 + 0.0005 * S * S) * dt;
      var cap = m.aDrift * (0.70 + 0.30 * mu) / Math.max(0.3, Math.abs(omega));     // 向心加速度上限 -> 弯越紧速度越低
      if (S > cap) S -= (S - cap) * 0.95 * dt;
      var beta = G.CLAMP(0.32 + 0.2 * into, 0.1, 0.54) * k;     // 目标滑移角
      this.vLat = G.DAMP(this.vLat, dir * S * Math.sin(beta), 8 * (0.6 + 0.4 * mu), dt);
      this.vLong = Math.sqrt(Math.max(0, S * S - this.vLat * this.vLat));
      yawRate = omega;
      this.charge = Math.min(1, this.charge + dt * (0.55 + 0.45 * Math.max(0, into)) / 1.6 * (m.nitroRate || 1));
      // 集满一格转换为一次可用氮气（最多存 1 次）；已有存量时集气停在满格等待
      if (this.charge >= 1 && this.nitro < 1) {
        this.nitro = 1; this.charge = 0; this.event = 'nitroReady';
      }
      this.skid = G.CLAMP(0.45 + 0.55 * k * (0.6 + 0.4 * Math.abs(into)), 0, 1);
    } else {
      // --- 纵向动力：低抓地路面加速/制动都会变弱 ---
      var tract = 0.58 + 0.42 * mu;
      if (input.throttle > 0) {
        this.vLong += m.accel * tract * (boosting ? 1.9 : 1) * (1 - G.CLAMP(this.vLong / vmaxNow, 0, 1)) * input.throttle * dt;
      }
      var braking = input.brake > 0;
      if (braking) {
        if (this.vLong > 0.5) this.vLong -= m.brakeForce * (0.74 + 0.26 * mu) * dt;
        else this.vLong = 0;                                      // 刹停，不再自动倒车
      }
      // 空气阻力 + 滚阻 + 松油门发动机制动
      var drag = 0.0006 * this.vLong * this.vLong + (input.throttle > 0 ? 0.5 : 2.4);
      this.vLong -= Math.sign(this.vLong) * Math.min(Math.abs(this.vLong), drag * dt);
      // 手刹（不打方向）= 强制动
      if (input.handbrake) this.vLong -= Math.sign(this.vLong) * Math.min(Math.abs(this.vLong), 16 * dt);

      // --- 纵向载荷转移：刹车重心前移 -> 前轮更咬地、转向更灵；加速后蹲 -> 略推头 ---
      var axRaw = G.CLAMP((this.vLong - vLong0) / Math.max(dt, 0.001), -55, 32);
      this.axS = G.DAMP(this.axS, axRaw, 9, dt);
      var loadF = G.CLAMP(0.5 - 0.0075 * this.axS, 0.30, 0.70);

      // --- 横向：侧向抓地上限（超过即推头、掉速）；接近极限时总抓地因载荷转移下降 ---
      var req = (this.vLong / m.wheelbase) * Math.tan(this.steerAngle) * (1 + 0.8 * (loadF - 0.5));
      var latUse = G.CLAMP(Math.abs(this.yawLast) * Math.abs(this.vLong) / Math.max(1, m.aLat * mu), 0, 1);
      var gripUse = 1 - 0.20 * latUse;                            // 渐进推头：越接近极限，可用抓地越少
      var capYaw = Math.max(0.02, (m.aLat * mu * gripUse) / Math.max(6, Math.abs(this.vLong)));
      yawRate = req >= 0 ? capYaw * Math.tanh(req / capYaw) : -capYaw * Math.tanh(-req / capYaw);
      var excess = Math.abs(req) - Math.abs(yawRate);
      if (excess > 0) this.vLong -= Math.sign(this.vLong) * Math.min(Math.abs(this.vLong), excess * Math.abs(this.vLong) * 0.10 * dt);
      this.vLat *= Math.exp(-(this.recoverT > 0 ? 6 : m.grip * (0.55 + 0.45 * mu)) * dt);
      // 重刹/推头时轮胎抱死留痕
      var skidT = 0;
      if (braking && this.vLong > 22) skidT = G.CLAMP((this.vLong - 22) / 24, 0, 0.7);
      if (excess > 0.12 && Math.abs(this.vLong) > 20) skidT = Math.max(skidT, G.CLAMP(excess * 1.5, 0, 0.6));
      this.skid = G.DAMP(this.skid, skidT, 12, dt);
    }
    heading -= yawRate * dt;                       // 屏幕右转 = 航向减小
    this.heading = heading; this.yawLast = yawRate;

    // --- 世界速度合成与位移 ---
    var fx = Math.sin(heading), fz = Math.cos(heading);
    var rx = Math.cos(heading), rz = -Math.sin(heading);
    var vx = fx * this.vLong + rx * this.vLat;
    var vz = fz * this.vLong + rz * this.vLat;
    this.pos.x += vx * dt; this.pos.z += vz * dt;

    // --- 赛道约束：按车身真实占位（宽/长/偏航角）与墙面碰撞，不再穿模 ---
    this.prevIdx = this.idx;
    this.idx = track.nearest(this.pos, this.idx);
    this.lat = track.lateral(this.pos, this.idx);
    var tn = track.TAN[this.idx], ty = Math.atan2(tn.x, tn.z), dpsi = G.wrapAngle(heading - ty);
    var ext = this.dims.w * 0.5 * Math.abs(Math.cos(dpsi)) + this.dims.l * 0.5 * Math.abs(Math.sin(dpsi));
    var side = this.lat >= 0 ? 1 : -1;
    var inner = track.wallInner ? track.wallInner(this.idx, side) : track.railOff;
    var limit = inner - ext - 0.03;
    if (Math.abs(this.lat) > limit) {
      var r = track.RIGHT[this.idx], over = Math.abs(this.lat) - limit;
      this.pos.x -= r.x * side * over; this.pos.z -= r.z * side * over;     // 只沿法向推回，不改变纵向位置
      var vRight = vx * r.x + vz * r.z, impact = Math.abs(vRight);
      if (vRight * side > 0) {
        vx -= r.x * vRight * 1.22; vz -= r.z * vRight * 1.22;
        this.vLong = vx * fx + vz * fz;
        this.vLat = vx * rx + vz * rz;
        // 贴墙摩擦：车头被墙“带”得与墙面平行（按当前朝向选方向，允许逆行/掉头）
        var fwdDot = G.wrapAngle(heading - ty);
        var goal = Math.abs(fwdDot) <= Math.PI / 2 ? ty : ty + Math.PI;
        this.heading += G.wrapAngle(goal - this.heading) * (1 - Math.exp(-7 * dt)) * G.CLAMP(0.35 + impact / 6, 0, 1);
        this.vLong *= 1 - G.CLAMP(0.5 + impact * 0.12, 0, 1.6) * dt;
        if (impact > 3.5 && this.hitCooldown <= 0) {
          this.vLong *= 0.78;
          this.hitCooldown = 0.7;
          this.shake = Math.min(1.2, impact / 8);
          this.event = 'hit';
          if (this.drifting && impact > 5) this._endDrift();
        }
        if (Math.abs(this.vLong) < 4) {              // 低速搁浅辅助：向路中心轻推
          this.pos.x -= r.x * side * 1.4 * dt; this.pos.z -= r.z * side * 1.4 * dt;
        }
      }
      this.lat = limit * side;
    }
    if (this.hitCooldown > 0) this.hitCooldown -= dt;

    // --- 路面高度 / 坡度 ---
    var P = track.P, N = track.N;
    var i0 = this.idx, tn0 = track.TAN[i0];
    if ((this.pos.x - P[i0].x) * tn0.x + (this.pos.z - P[i0].z) * tn0.z < 0) i0 = (i0 - 1 + N) % N;   // 车在采样点之前：用前一段
    var nxt = (i0 + 1) % N;
    var segA = P[i0], segB = P[nxt];
    var segLen = Math.max(0.001, segA.distanceTo(segB));
    var t = G.CLAMP(((this.pos.x - segA.x) * (segB.x - segA.x) + (this.pos.z - segA.z) * (segB.z - segA.z)) / (segLen * segLen), 0, 1);
    var gyN = G.LERP(segA.y, segB.y, t);
    var slopeSeg = (segB.y - segA.y) / segLen;            // 单段坡度：跳台台唇的抛射速度靠它（平滑坡度会把台唇抹平）
    // 坡度取前后各 6 个采样点（≈22m）估算，避免跳台台唇等单段台阶让车身俯仰突然翻起
    var iA = (this.idx - 6 + N) % N, iB = (this.idx + 6) % N;
    var dxz = Math.hypot(P[iB].x - P[iA].x, P[iB].z - P[iA].z) || 1;
    this.slope = (P[iB].y - P[iA].y) / dxz;
    if (track.surfaceAt) this._vertical(dt, gyN, slopeSeg, vx, vz, tn);
    else { this.pos.y = gyN; this.air = false; this.vy = 0; }
    // 腾空时车头沿抛物线姿态，落地后回到地形俯仰
    var targetPitch = this.air
      ? G.CLAMP(Math.atan2(this.vy, Math.max(6, Math.abs(this.vLong))), -0.55, 0.55)
      : Math.atan(this.slope);
    this.pitch = G.DAMP(this.pitch, targetPitch, this.air ? 4 : 8, dt);

    this.slip = G.CLAMP(Math.abs(this.vLat) / (Math.abs(this.vLong) * 0.35 + 4), 0, 1);

    // --- 拉力路面：沥青/碎石/泥地/沙地/涉水 影响抓地与扬尘 ---
    if (sfc) {
      this.dust = sfc.dust; this.wet = sfc.water; this.sIdx = sfc.idx; this.sw0 = sfc.mu;
      this.vLong -= Math.sign(this.vLong) * Math.min(Math.abs(this.vLong), sfc.rr * 9.8 * dt);
    } else { this.dust = 0; this.wet = 0; this.sIdx = 0; this.sw0 = 1; }
  },
  // 垂向：贴地 / 坡顶·跳台台唇抛射腾空 / 落地压缩
  _vertical: function (dt, gy, slopeSeg, vx, vz, tn) {
    var g = 9.81;
    this.gy = gy;
    var vyG = slopeSeg * (vx * tn.x + vz * tn.z);     // 沿坡面的地面抬升速度
    if (this.air) {
      this.airT += dt;
      this.vy -= g * dt;
      this.pos.y += this.vy * dt;
      if (this.pos.y <= gy || this.airT > 4) {
        var imp = vyG - this.vy;                      // 相对地面的下落速度
        this.pos.y = gy; this.air = false; this.airT = 0; this.vy = vyG;
        if (imp > 2.2) {
          this.rideZ = -Math.min(0.24, imp * 0.032);  // 落地悬挂压缩（视觉）
          this.vLong *= 1 - Math.min(0.1, imp * 0.007);
          this.shake = Math.max(this.shake, Math.min(1.1, imp / 9));
          if (imp > 4) this.event = 'land';
        }
      }
    } else {
      var yb = this.pos.y + this.vy * dt - 0.5 * g * dt * dt;
      // 地面比抛物线下落得更快 -> 离地（跳台台唇 / 坡顶）
      if (yb > gy + 0.004 && this.vy - vyG > 1.2) { this.air = true; this.airT = 0; this.pos.y = yb; }
      else { this.pos.y = gy; this.vy = vyG; }
    }
    this.rideZ = G.DAMP(this.rideZ, 0, 6, dt);
  }
};
})();
