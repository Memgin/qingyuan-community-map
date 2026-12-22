import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeLids } from './eyelids.js';
import { bindEyes, limitGaze } from './gaze.js';

const EDITION = 'street';
const MODEL_URL = '/models/nichuangzai-street-relief.glb';
const BREATH_PERIOD = 4.1;
const YAW_OFFSET = -Math.PI * 0.5;
const EYE_HEIGHT_LOCAL = 0.086;

const stageEl = document.getElementById('ipModel');
if (stageEl) {
  let active = false;
  let initialized = false;
  let loading = false;
  let loaded = false;
  let loadError = null;
  let rafId = 0;
  let frameCount = 0;
  let meshCount = 0;
  let eyelidsBound = false;
  let blinkCount = 0;
  let maxBlinkObserved = 0;

  let renderer = null;
  let scene = null;
  let camera = null;
  let rimLight = null;
  let activeEntry = null;
  let resizeObserver = null;

  // 动画与表情状态（沿用 neon-dot-studio 街头版眨眼与呼吸曲线）
  const expression = { value: new THREE.Vector4(0, 0, 0, 0) };
  const pointerTarget = new THREE.Vector2(0, 0);
  const idleTarget = new THREE.Vector2(0, 0.04);
  const attention = new THREE.Vector2(0, 0);
  const glance = new THREE.Vector2(0, 0);
  const targetLook = new THREE.Vector2(0, 0);
  const targetOffset = new THREE.Vector2(0, 0);
  const eyeOffset = new THREE.Vector2(0, 0);
  const headIntent = new THREE.Vector2(0, 0);
  const headTurn = new THREE.Vector2(0, 0);
  const targetTurn = new THREE.Vector2(0, 0);
  const projVec = new THREE.Vector3();

  let stateMode = 'idle'; // 'idle' | 'listening' | 'thinking'
  let elapsed = 0;
  let lastFrameMs = 0;
  let nextBlink = 1.4; // 进页后很快自然眨一次眼，增强鲜活感
  let inBlink = false;
  let nextIdleMove = 1.8;
  let nextScan = 2.0;
  let scanStart = -10;
  let lastPointerMs = 0;
  let touchHoldUntilMs = 0;
  let inputFocused = false;
  let manualOverrideUntilMs = 0;
  let thinkingTimer = 0;

  function setStatusIndicator(text, isErr) {
    let el = stageEl.querySelector('.lumina-street-status');
    if (!text) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement('span');
      el.className = 'lumina-street-status';
      stageEl.appendChild(el);
    }
    el.textContent = text;
    el.dataset.error = isErr ? '1' : '0';
  }

  function resizeRenderer() {
    if (!renderer || !camera) return;
    const rect = stageEl.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || stageEl.clientWidth || 124));
    const h = Math.max(1, Math.round(rect.height || stageEl.clientHeight || 124));
    camera.aspect = w / h;
    camera.fov = 2 * THREE.MathUtils.radToDeg(
      Math.atan(Math.tan((16.2 * Math.PI) / 180) / Math.min(1, camera.aspect * 1.06))
    );
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
  }

  function initThree() {
    if (initialized) return true;
    try {
      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
      camera.position.set(0, 0.14, 3.35);
      camera.lookAt(0, 0.04, 0);

      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.className = 'lumina-street-canvas';
      renderer.domElement.setAttribute('aria-hidden', 'true');
      stageEl.innerHTML = '';
      stageEl.appendChild(renderer.domElement);

      // 与 neon-dot-studio 街头版一致的 3 点影棚布光 + 暖色轮廓光
      const hemiLight = new THREE.HemisphereLight(0xf8fafc, 0x1e2438, 1.42);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.2);
      keyLight.position.set(2.5, 3.8, 3.2);
      scene.add(keyLight);

      const fillLight = new THREE.DirectionalLight(0xcbd5e1, 1.08);
      fillLight.position.set(-3.2, 1.5, 2.0);
      scene.add(fillLight);

      rimLight = new THREE.PointLight(0xff7b3a, 4.2, 10);
      rimLight.position.set(0, 0.85, -2.2);
      scene.add(rimLight);

      const underLight = new THREE.PointLight(0xff7b3a, 1.6, 6);
      underLight.position.set(0, -1.1, 0.6);
      scene.add(underLight);

      renderer.domElement.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        stopLoop();
      });
      renderer.domElement.addEventListener('webglcontextrestored', () => {
        if (active && !document.hidden) startLoop();
      });

      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => resizeRenderer());
        resizeObserver.observe(stageEl);
      }
      resizeRenderer();
      initialized = true;
      return true;
    } catch (err) {
      loadError = String(err && err.message ? err.message : err);
      setStatusIndicator('3D 不可用', true);
      return false;
    }
  }

  function loadStreetModel() {
    if (loaded || loading) return;
    if (!initThree()) return;
    loading = true;
    setStatusIndicator('唤醒中…', false);

    const loader = new GLTFLoader();
    loader.load(
      MODEL_URL,
      (gltf) => {
        loading = false;
        const wrapper = new THREE.Group();
        const model = gltf.scene;
        model.scale.setScalar(1.42);
        model.rotation.y = YAW_OFFSET;

        let faceMesh = null;
        let count = 0;
        model.traverse((obj) => {
          if (obj.isMesh) {
            count++;
            obj.frustumCulled = false;
            bindEyes(obj, EDITION, eyeOffset, expression);
            if (obj.userData && obj.userData.streetInlay) return;
            faceMesh = obj;
            if (obj.material) {
              obj.material.roughness = 0.42;
              obj.material.metalness = 0.08;
            }
          }
        });
        meshCount = count;

        const updateLids = faceMesh ? makeLids(faceMesh, EDITION) : null;
        eyelidsBound = typeof updateLids === 'function';
        wrapper.add(model);
        scene.add(wrapper);

        activeEntry = { wrapper, model, updateLids };
        loaded = true;
        loadError = null;
        setStatusIndicator('', false);
        resizeRenderer();
        if (active && !document.hidden) startLoop();
      },
      undefined,
      (err) => {
        loading = false;
        loadError = String(err && err.message ? err.message : err);
        setStatusIndicator('加载失败', true);
      }
    );
  }

  function updatePointerFromClient(clientX, clientY, isTouch) {
    if (!camera || !renderer) return;
    const rect = stageEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    // 计算角色双眼在屏幕上的真实位置，确保推荐页顶部小窗口中视线精准指向触摸/光标位置
    projVec.set(0, EYE_HEIGHT_LOCAL, 0).project(camera);
    const eyeScreenX = rect.left + (projVec.x * 0.5 + 0.5) * rect.width;
    const eyeScreenY = rect.top + (-projVec.y * 0.5 + 0.5) * rect.height;

    const spanX = Math.max(window.innerWidth * 0.42, rect.width * 1.4, 140);
    const spanY = Math.max(window.innerHeight * 0.32, rect.height * 1.4, 140);
    const nx = THREE.MathUtils.clamp((clientX - eyeScreenX) / spanX, -1.35, 1.35);
    const ny = THREE.MathUtils.clamp((eyeScreenY - clientY) / spanY, -1.35, 1.35);

    pointerTarget.set(nx * 1.25, ny * 1.25);
    const now = performance.now();
    lastPointerMs = now;
    if (isTouch) touchHoldUntilMs = now + 1800;
  }

  function triggerBlinkNow() {
    nextBlink = elapsed + 0.01;
  }

  function updateExpression(t, dt) {
    if (!activeEntry) return;
    const m = expression.value;

    // 1. 街头版原装眨眼包络（0..0.085 闭眼，0.112..0.272 睁眼）
    const age = t - nextBlink;
    const blinkVal =
      THREE.MathUtils.smoothstep(age, 0, 0.085) *
      (1 - THREE.MathUtils.smoothstep(age, 0.112, 0.272));
    m.x = blinkVal;
    if (blinkVal > maxBlinkObserved) maxBlinkObserved = blinkVal;
    if (blinkVal > 0.35 && !inBlink) {
      inBlink = true;
      blinkCount++;
    } else if (blinkVal < 0.05 && inBlink) {
      inBlink = false;
    }
    if (age > 0.29) {
      // 偶尔自然双眨眼，其余间隔 2.8~6.2 秒
      const quickDouble = blinkCount > 0 && blinkCount % 5 === 0 && age < 0.45;
      nextBlink = quickDouble ? (t + 0.16) : (t + 2.8 + Math.random() * 3.4);
    }

    // 2. 街头版胸腔柔和呼吸（4.1 秒周期）
    const phase = (t * 2 * Math.PI) / BREATH_PERIOD;
    m.y = 0.0055 * (0.5 - 0.5 * Math.cos(phase + 0.16 * Math.sin(phase)));

    // 3. 视线目标：手动测试/触摸跟随 > 输入框专注聆听 > 思考扫描 > 无鼠标自然待机
    const now = performance.now();
    const hasRecentPointer =
      now < manualOverrideUntilMs ||
      now < touchHoldUntilMs ||
      (lastPointerMs > 0 && now - lastPointerMs < 2400);

    if (hasRecentPointer) {
      attention.copy(pointerTarget);
    } else if (stateMode === 'thinking') {
      attention.set(0.28, 0.48);
      if (t >= nextScan) {
        scanStart = t;
        nextScan = t + 2.2 + Math.random() * 2.4;
        glance.set(
          (Math.random() < 0.5 ? -1 : 1) * (0.18 + Math.random() * 0.16),
          Math.random() * 0.14 - 0.06
        );
      }
    } else if (inputFocused || stateMode === 'listening') {
      // 聚焦输入框时自然低头看下方输入区，偶有轻微扫视
      attention.set(Math.sin(t * 0.65) * 0.12, -0.76);
    } else {
      // 移动端无鼠标自然待机：柔和缓慢环顾 + 回到正视用户
      if (t >= nextIdleMove) {
        nextIdleMove = t + 2.4 + Math.random() * 2.8;
        if (Math.random() < 0.42) {
          idleTarget.set(0, 0.04); // 回到与用户对视
        } else {
          idleTarget.set(
            (Math.random() * 2 - 1) * 0.52,
            (Math.random() * 2 - 1) * 0.34
          );
        }
      }
      attention.set(
        idleTarget.x + Math.sin(t * 0.55) * 0.06,
        idleTarget.y + Math.cos(t * 0.42) * 0.04
      );
    }

    const scanAge = t - scanStart;
    const scanGain =
      stateMode === 'thinking'
        ? THREE.MathUtils.smoothstep(scanAge, 0, 0.095) *
          (1 - THREE.MathUtils.smoothstep(scanAge, 0.24, 0.62))
        : 0;

    targetLook.copy(attention).addScaledVector(glance, scanGain);
    limitGaze(EDITION, targetLook, targetOffset);
    eyeOffset.lerp(targetOffset, 1 - Math.exp(-dt / 0.1));

    // 4. 舒缓头部微转（±4.2° 防晕上限，与视线解耦更自然）
    const cap = THREE.MathUtils.degToRad(4.2);
    headIntent.lerp(attention, 1 - Math.exp(-dt / 0.18));
    targetTurn
      .set(Math.tanh(headIntent.x) * 0.94, Math.tanh(headIntent.y) * 0.57)
      .clampLength(0, 1);
    headTurn.lerp(targetTurn, 1 - Math.exp(-dt / 0.32));
    activeEntry.wrapper.rotation.set(-cap * headTurn.y, cap * headTurn.x, 0, 'YXZ');

    // 锁定静态姿态，仅叠加柔和微呼吸与视线
    const root = activeEntry.model.children[0];
    if (root) {
      root.position.set(0, 0, 0);
      root.quaternion.identity();
      root.scale.setScalar(1);
    }

    if (activeEntry.updateLids) {
      activeEntry.updateLids(m);
    }
  }

  function tick(nowMs) {
    if (!active || document.hidden) {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(tick);
    if (!lastFrameMs) lastFrameMs = nowMs;
    const dt = Math.min(Math.max((nowMs - lastFrameMs) / 1000, 0.001), 0.05);
    lastFrameMs = nowMs;
    elapsed += dt;

    if (rimLight) {
      rimLight.intensity = 3.9 + Math.sin(elapsed * 1.6) * 0.55;
    }
    if (activeEntry) {
      updateExpression(elapsed, dt);
    }
    if (renderer && scene && camera) {
      renderer.render(scene, camera);
      frameCount++;
    }
  }

  function startLoop() {
    if (rafId || !active || document.hidden) return;
    lastFrameMs = 0;
    rafId = requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function setActive(on) {
    active = !!on;
    if (active) {
      if (!loaded && !loading) loadStreetModel();
      else {
        resizeRenderer();
        startLoop();
      }
    } else {
      stopLoop();
    }
  }

  function setState(nextState) {
    if (nextState === 'idle' || nextState === 'listening' || nextState === 'thinking') {
      stateMode = nextState;
    }
  }

  // ---- 移动端触摸 + 桌面指针交互绑定 ----
  const guidePanel = stageEl.closest('.recommend-panel') || document;

  stageEl.addEventListener('pointerdown', (e) => {
    if (!active) return;
    updatePointerFromClient(e.clientX, e.clientY, e.pointerType === 'touch');
    triggerBlinkNow();
  }, { passive: true });

  guidePanel.addEventListener('pointerdown', (e) => {
    if (!active) return;
    updatePointerFromClient(e.clientX, e.clientY, e.pointerType === 'touch');
  }, { passive: true });

  window.addEventListener('pointermove', (e) => {
    if (!active) return;
    if (e.pointerType === 'touch' || e.pointerType === 'mouse' || e.pointerType === 'pen') {
      updatePointerFromClient(e.clientX, e.clientY, e.pointerType === 'touch');
    }
  }, { passive: true });

  window.addEventListener('pointerup', (e) => {
    if (!active) return;
    if (e.pointerType === 'touch') {
      touchHoldUntilMs = performance.now() + 1400;
    }
  }, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else if (active && loaded) startLoop();
  });

  // 与推荐输入框和提交动作联动（聆听 / 思考）
  const recInput = document.getElementById('recommendInput');
  const recForm = document.getElementById('recommendForm');
  const recResult = document.getElementById('recommendResult');
  if (recInput) {
    recInput.addEventListener('focus', () => {
      inputFocused = true;
      setState('listening');
    });
    recInput.addEventListener('blur', () => {
      inputFocused = false;
      if (stateMode === 'listening') setState('idle');
    });
  }
  if (recForm) {
    recForm.addEventListener('submit', () => {
      setState('thinking');
      triggerBlinkNow();
      clearTimeout(thinkingTimer);
      thinkingTimer = setTimeout(() => {
        if (stateMode === 'thinking') setState('idle');
      }, 3600);
    });
  }
  if (recResult && typeof MutationObserver === 'function') {
    new MutationObserver(() => {
      if (stateMode === 'thinking' && recResult.textContent && recResult.textContent.trim()) {
        clearTimeout(thinkingTimer);
        thinkingTimer = setTimeout(() => setState('idle'), 900);
      }
    }).observe(recResult, { childList: true, characterData: true, subtree: true });
  }

  window.QYLuminaStreet = {
    setActive,
    setState,
    triggerBlink: triggerBlinkNow,
    lookAt(nx, ny, holdMs = 2500) {
      pointerTarget.set(
        THREE.MathUtils.clamp(Number(nx) || 0, -1.35, 1.35),
        THREE.MathUtils.clamp(Number(ny) || 0, -1.35, 1.35)
      );
      const now = performance.now();
      lastPointerMs = now;
      manualOverrideUntilMs = now + holdMs;
    },
    getDebugState() {
      return {
        edition: EDITION,
        modelUrl: MODEL_URL,
        active,
        loading,
        loaded,
        loadError,
        frameCount,
        meshCount,
        eyelidsBound,
        stateMode,
        blinkCount,
        blinkNow: Number(expression.value.x.toFixed(4)),
        maxBlinkObserved: Number(maxBlinkObserved.toFixed(4)),
        breathNow: Number(expression.value.y.toFixed(5)),
        eyeOffset: [Number(eyeOffset.x.toFixed(3)), Number(eyeOffset.y.toFixed(3))],
        headTurn: [Number(headTurn.x.toFixed(3)), Number(headTurn.y.toFixed(3))],
      };
    },
  };

  // 若加载完脚本时当前已在推荐页，立即激活
  if (document.body.getAttribute('data-qy-view') === 'guide') {
    setActive(true);
  }
}
