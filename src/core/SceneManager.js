import * as THREE from 'three';
import { CONFIG } from './Config.js';
import { Device } from './Device.js';

const HALF = (CONFIG.MAP_SIZE - 1) / 2;
/** 타일 좌표 → 월드 좌표 */
export const toWorld = (t) => t - HALF;

// 렌더러 · 카메라 · 조명 · 씬 관리
export class SceneManager {
  constructor(canvas) {
    // 모바일: 안티앨리어싱 대신 적당한 해상도(최대 1.5배)로 → 발열/배터리·프레임 안정
    this.lowPower = Device.lowPower;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !this.lowPower || window.devicePixelRatio < 2, powerPreference: 'high-performance' });
    this.maxPixelRatio = this.lowPower ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.maxPixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = this.makeSky();
    this.scene.fog = new THREE.Fog(0xbfe6ff, 30, 60);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
    this.cameraMode = 'menu';
    this.menuAngle = 0;
    this.shake = 0;
    this.camTarget = new THREE.Vector3(0, 0, 0.6);
    this.gamePos = new THREE.Vector3(0, 19.8, 15.3);
    this.camera.position.copy(this.gamePos);
    this.camera.lookAt(this.camTarget);

    this.setupLights();
    this.initQuality();
    this.onResize = this.onResize.bind(this);
    window.addEventListener('resize', this.onResize);
    // 화면 회전: 일부 모바일 브라우저는 회전 직후 크기를 늦게 알려 줌 → 한 번 더 맞춤
    window.addEventListener('orientationchange', () => setTimeout(this.onResize, 250));
    // 모바일 브라우저 주소창·하단 툴바가 나타나고 사라질 때 보이는 높이가 바뀜 → 화면·카메라 다시 맞춤
    let vvPending = false;
    window.visualViewport?.addEventListener('resize', () => {
      if (vvPending) return;
      vvPending = true;
      requestAnimationFrame(() => {
        vvPending = false;
        this.onResize();
      });
    });
    Device.onChange(this.onResize);
    this.onResize();
  }

  makeSky(stops = ['#5ec8ff', '#a9e3ff', '#e8f8ff']) {
    const key = stops.join();
    this.skyCache ??= new Map();
    if (this.skyCache.has(key)) return this.skyCache.get(key);
    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 256;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, stops[0]);
    g.addColorStop(0.55, stops[1]);
    g.addColorStop(1, stops[2]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 2, 256);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    this.skyCache.set(key, t);
    return t;
  }

  /** 맵별 조명 · 하늘 · 안개 적용 */
  applyEnvironment(env) {
    this.scene.background = this.makeSky(env.sky);
    this.scene.fog.color.setHex(env.fog.color);
    this.fogBase = { near: env.fog.near, far: env.fog.far };
    this.applyFog();
    this.hemi.color.setHex(env.hemi.sky);
    this.hemi.groundColor.setHex(env.hemi.ground);
    this.hemi.intensity = env.hemi.intensity;
    this.sun.color.setHex(env.sun.color);
    this.sun.intensity = env.sun.intensity;
    this.renderer.toneMappingExposure = env.exposure ?? 1.05;
  }

  setupLights() {
    const hemi = new THREE.HemisphereLight(0xdff4ff, 0x6aa04a, 1.25);
    this.scene.add(hemi);
    this.hemi = hemi;

    const sun = new THREE.DirectionalLight(0xfff3dc, 2.4);
    sun.position.set(-7, 16, 9);
    sun.castShadow = true;
    const shadowRes = this.lowPower ? 1024 : 2048;
    sun.shadow.mapSize.set(shadowRes, shadowRes);
    const s = 13;
    Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 45 });
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    sun.shadow.radius = 3;
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.sun = sun;

    const fill = new THREE.DirectionalLight(0xbfe0ff, 0.5);
    fill.position.set(8, 6, -6);
    this.scene.add(fill);
  }

  setMode(mode) {
    this.cameraMode = mode;
  }

  addShake(amount) {
    this.shake = Math.min(0.35, this.shake + amount);
  }

  onResize() {
    // 실제 게임 영역(#game-root, 100dvh) 크기 기준 → 주소창/툴바 변화와 UI 배치가 항상 일치
    const box = this.renderer.domElement.parentElement;
    const w = box?.clientWidth || window.innerWidth;
    const h = box?.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.maxPixelRatio));
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.camera.aspect = aspect;
    const portrait = aspect < 0.85;
    // 세로 화면은 시야각을 넓혀 카메라가 너무 멀어지지 않게 (멀어지면 안개에 묻혀 흐려짐)
    this.camera.fov = portrait ? 56 : 40;
    const BASE_DIST = Math.hypot(19.8, 15.3); // 가로 화면 기준 거리 (≈25)
    let dist = BASE_DIST * Math.max(1, 1.45 / aspect);
    if (portrait) {
      // 맵 폭(벽 포함 약 18칸 + 여유)이 가로 시야에 딱 들어오는 거리
      const hHalf = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * aspect);
      // 태블릿 세로(덜 좁은 화면)는 위아래 UI 와 겹치지 않도록 여유를 더 둠
      const margin = aspect > 0.6 ? 2.6 : 0.9;
      dist = Math.max(BASE_DIST * 0.9, (CONFIG.MAP_SIZE / 2 + margin) / Math.tan(hHalf));
    }
    const dir = new THREE.Vector3(0, 19.8, 15.3).normalize();
    this.camDir = dir.clone();
    this.gamePos.copy(dir.clone().multiplyScalar(dist));
    this.distExtra = Math.max(0, dist - BASE_DIST);
    this.menuScale = portrait ? Math.max(1, dist / BASE_DIST) * 0.92 : 1; // 메인 화면 회전 카메라 거리
    // 세로 + 터치 조작: 아래쪽 조이스틱/버튼 자리를 비우도록 맵을 살짝 위로
    this.camTarget.set(0, 0, portrait && Device.touch ? 2.4 : 0.6);
    this.camera.updateProjectionMatrix();
    this.computeZoom(aspect, portrait, dist);
    this.applyFog();
  }

  /**
   * 휴대폰 확대 카메라: 화면에 약 11칸이 보이도록 당겨서 내 캐릭터를 따라감.
   * 맵 가장자리에서는 맵 밖이 과하게 보이지 않도록 따라가는 범위를 제한.
   */
  computeZoom(aspect, portrait, overviewDist) {
    const phone = Math.min(window.innerWidth, window.innerHeight) < 600;
    this.zoomAvailable = Device.touch || phone;
    const saved = localStorage.getItem('bubbleArena.zoom');
    this.zoomed = this.zoomAvailable && (saved === null ? phone : saved === '1');
    const vHalf = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const hHalf = Math.atan(Math.tan(vHalf) * aspect);
    // 확대 시점은 조금 더 위에서 내려다봄(약 60°) → 높은 블록·기둥에 캐릭터/물풍선이 덜 가려짐
    const ELEV = THREE.MathUtils.degToRad(60);
    this.zoomDir = new THREE.Vector3(0, Math.sin(ELEV), Math.cos(ELEV));
    const SIN_ELEV = Math.sin(ELEV); // 바닥에서 세로 범위가 늘어나는 비율
    // 화면에 보일 칸 수 (짧은 쪽 기준).
    // 세로: 정사각형 맵(17칸)이 세로 화면 높이를 채우려면 가로 약 8칸 → 캐릭터도 크게 보임 (빈 아래 여백 제거)
    // 가로: 원근감 때문에 조금 더 넓게 12칸
    const VIEW = portrait ? 8 : 12;
    const distW = VIEW / 2 / Math.tan(hHalf);
    const distH = ((VIEW / 2) * SIN_ELEV) / Math.tan(vHalf);
    this.zoomDist = Math.min(overviewDist, Math.max(distW, distH));
    // 가장자리에서도 캐릭터가 화면 구석 UI(점수판·조이스틱) 밑에 숨지 않도록 맵 밖으로 약 2칸까지는 따라감
    const R = CONFIG.MAP_SIZE / 2 + 2.4;
    this.clampX = Math.max(0, R - this.zoomDist * Math.tan(hHalf));
    const cz = Math.max(0, R - (this.zoomDist * Math.tan(vHalf)) / SIN_ELEV);
    this.zMin = -cz;
    this.zMax = cz;
    this.vBand = null;
    if (portrait) {
      // 세로 화면 위아래 추적:
      //  1) 맵 범위: 위 끝은 상단 한 줄 HUD(7%) 아래로, 아래 끝은 화면 맨 아래(100%)까지 → 화면 높이를 꽉 채움
      //  2) 캐릭터 띠(데드존): 화면 높이 20%~60% 안에 있도록 → 아래 조이스틱·물풍선 버튼에 가려지지 않음
      //  둘이 충돌하면(맵 가장자리) 캐릭터가 보이는 쪽을 우선
      const edge = CONFIG.MAP_SIZE / 2 + 0.2;
      const a = this.solveLookZ(-edge, Device.touch ? 0.07 : 0.1); // 이보다 작으면 위쪽이 빔
      const b = this.solveLookZ(edge, 1.0); // 이보다 크면 아래쪽이 빔
      this.zMin = Math.min(a, b);
      this.zMax = Math.max(a, b);
      // 세로에서는 좌우 추적으로 캐릭터가 항상 가로 가운데(조이스틱과 물풍선 버튼 사이)에 있으므로
      // 아래로 화면 70% 까지 내려와도 조작 버튼에 가려지지 않음 → 맵 아래 끝에서도 빈 공간이 적음
      this.vBand = Device.touch
        ? { lo: this.solveLookZ(0, 0.7), hi: this.solveLookZ(0, 0.2) } // 캐릭터 기준 주시점 허용 범위
        : null;
    }
    // 가로 화면: 좌우 아래 구석이 조이스틱·물풍선 버튼 → 캐릭터가 화면 가운데 약 45% 안에 머물도록
    // 데드존 방식으로 좌우를 따라감 (가운데에서는 카메라가 가만히 있어 화면이 덜 흔들림)
    this.deadBand = portrait ? 0 : this.zoomDist * Math.tan(hHalf) * 0.45;
    if (!portrait) this.clampX = R;
    // 캐릭터를 화면 중앙보다 약간 위에 (아래쪽은 조이스틱·물풍선 버튼 자리)
    this.zoomOffsetZ = portrait && Device.touch ? 1.2 : Device.touch ? 0.8 : 0.3;
  }

  /** 월드 z 위치(worldZ)가 화면 세로 비율 screenY(0=위, 1=아래)에 오도록 하는 카메라 주시점 z (이분 탐색) */
  solveLookZ(worldZ, screenY) {
    const cam = this.camera.clone();
    const look = new THREE.Vector3();
    const p = new THREE.Vector3();
    const yAt = (lz) => {
      look.set(0, 0, lz);
      cam.position.copy(look).addScaledVector(this.zoomDir, this.zoomDist);
      cam.lookAt(look);
      cam.updateMatrixWorld();
      p.set(0, 0, worldZ).project(cam);
      return (1 - p.y) / 2;
    };
    let lo = -30;
    let hi = 30; // lookZ 가 커질수록 같은 지점이 화면 위로 올라감 (y 감소)
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (yAt(mid) > screenY) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  setZoom(on) {
    if (!this.zoomAvailable) return;
    this.zoomed = on;
    localStorage.setItem('bubbleArena.zoom', on ? '1' : '0');
  }

  /** 따라갈 위치 (월드 좌표). null 이면 전체 보기 */
  setFollow(x, z) {
    if (x === null) this.followPos = null;
    else (this.followPos ??= new THREE.Vector3()).set(x, 0, z);
  }

  /** 카메라가 멀어진 만큼 안개도 뒤로 (세로 화면에서 맵이 뿌옇게 보이지 않도록) */
  applyFog() {
    if (!this.fogBase) return;
    const extra = (this.distExtra || 0) * (this.menuScale > 1 ? 1.2 : 1);
    this.scene.fog.near = this.fogBase.near + extra;
    this.scene.fog.far = this.fogBase.far + extra;
  }

  update(dt, time) {
    this.measurePerf(dt);
    if (this.cameraMode === 'menu') {
      this.menuAngle += dt * 0.12;
      const r = 19.6 * (this.menuScale || 1);
      const target = new THREE.Vector3(Math.sin(this.menuAngle) * r, 12.4 * (this.menuScale || 1), Math.cos(this.menuAngle) * r);
      this.camera.position.lerp(target, Math.min(1, dt * 2));
      this.camera.lookAt(0, 0, 0);
    } else {
      this.look ??= this.camTarget.clone();
      this.desiredPos ??= new THREE.Vector3();
      this.desiredLook ??= new THREE.Vector3();
      if (this.zoomed && this.followPos) {
        // 확대: 캐릭터를 부드럽게 따라감 (가장자리에서는 멈춤)
        const f = this.followPos;
        let fx = f.x;
        if (this.deadBand) {
          // 데드존: 캐릭터가 가운데 띠를 벗어날 때만 카메라가 옆으로 이동
          this.camX = THREE.MathUtils.clamp(this.camX ?? 0, f.x - this.deadBand, f.x + this.deadBand);
          fx = this.camX;
        }
        let lz;
        if (this.vBand) {
          // 세로: 데드존 추적 → 맵이 화면을 채우는 범위로 제한 → 그래도 캐릭터는 반드시 띠 안에
          this.camZ = THREE.MathUtils.clamp(this.camZ ?? f.z, f.z + this.vBand.lo, f.z + this.vBand.hi);
          lz = THREE.MathUtils.clamp(this.camZ, this.zMin, this.zMax);
          lz = THREE.MathUtils.clamp(lz, f.z + this.vBand.lo, f.z + this.vBand.hi);
        } else {
          lz = THREE.MathUtils.clamp(f.z + this.zoomOffsetZ, this.zMin, this.zMax);
        }
        this.desiredLook.set(THREE.MathUtils.clamp(fx, -this.clampX, this.clampX), 0, lz);
        this.desiredPos.copy(this.desiredLook).addScaledVector(this.zoomDir, this.zoomDist);
      } else {
        this.desiredLook.copy(this.camTarget);
        this.desiredPos.copy(this.gamePos);
      }
      const k = Math.min(1, dt * 4);
      this.look.lerp(this.desiredLook, k);
      this.camera.position.lerp(this.desiredPos, k);
      this.camera.lookAt(this.look);
      if (this.shake > 0.001) {
        this.camera.position.x += (Math.random() - 0.5) * this.shake;
        this.camera.position.y += (Math.random() - 0.5) * this.shake;
        this.shake *= Math.pow(0.002, dt);
      }
    }
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  // ---------------- 자동 그래픽 품질 ----------------
  // 화면을 그리는 속도(FPS)가 계속 낮으면 해상도·그림자 품질을 한 단계씩 낮춘다 (다시 올리지는 않음 → 깜빡임 방지).
  // 0: 기본  1: 그림자 1024 · 해상도 1.25배  2: 해상도 1배  3: 그림자 512 · 해상도 0.75배
  // 주소 뒤 ?quality=0~3 을 붙이면 그 단계로 고정 (자동 조절 끔)
  initQuality() {
    this.basePixelRatio = this.maxPixelRatio;
    this.baseShadowRes = this.sun.shadow.mapSize.x;
    this.quality = 0;
    this.perf = { frames: 0, time: 0, warmup: 3 };
    const forced = new URLSearchParams(location.search).get('quality');
    this.qualityLocked = forced !== null && /^[0-3]$/.test(forced);
    if (this.qualityLocked) this.setQuality(Number(forced));
  }

  setQuality(level) {
    this.quality = level;
    const prCap = [this.basePixelRatio, Math.min(this.basePixelRatio, 1.25), 1, 0.75][level];
    const shadowRes = [this.baseShadowRes, 1024, 1024, 512][level];
    this.maxPixelRatio = prCap;
    const sh = this.sun.shadow;
    if (sh.mapSize.x !== shadowRes) {
      sh.mapSize.set(shadowRes, shadowRes);
      sh.map?.dispose();
      sh.map = null;
    }
    this.onResize?.();
  }

  /** 매 프레임 실제 간격(dt)으로 FPS 를 재고, 2초 평균이 28 미만이면 (절전 모드의 30FPS 제한은 그대로 둠) 품질 한 단계 낮춤 */
  measurePerf(dt) {
    if (this.qualityLocked || this.quality >= 3) return;
    if (document.hidden || dt >= 0.25) return; // 탭 전환 직후 같은 긴 공백은 제외
    const p = this.perf;
    if (p.warmup > 0) {
      p.warmup -= dt; // 시작 직후(셰이더 준비 등) 끊김은 제외
      return;
    }
    p.frames++;
    p.time += dt;
    if (p.time < 2) return;
    const fps = p.frames / p.time;
    p.frames = 0;
    p.time = 0;
    if (fps < 28) {
      this.setQuality(this.quality + 1);
      p.warmup = 1.5; // 바뀐 설정이 자리 잡을 때까지 잠깐 쉬었다가 다시 측정
      if (import.meta.env?.DEV) console.info(`[quality] FPS ${fps.toFixed(1)} → 품질 단계 ${this.quality}`);
    }
  }
}
