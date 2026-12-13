const installed = new Set();
const integer = (value) => Number.isSafeInteger(value) && value >= 0;

function methodOwner(object, key) {
  for (let owner = object; owner; owner = Object.getPrototypeOf(owner)) {
    if (Object.hasOwn(owner, key)) return owner;
  }
}

function addDraw(record, perInstance, instances) {
  record.draws++;
  const total = record.triangles + perInstance * instances;
  if (!integer(perInstance) || !integer(instances) || !integer(total)) {
    record.unresolvedDraws++;
    return false;
  }
  record.triangles = total;
  return true;
}

function addUnresolved(record, reasons, reason) {
  record.draws++;
  record.unresolvedDraws++;
  reasons.add(reason);
}

function counters() {
  return { triangles: 0, draws: 0, unresolvedDraws: 0 };
}

const gpuTopologies = new Map([
  ["triangle-list", (count) => Math.floor(count / 3)],
  ["triangle-strip", (count) => Math.max(0, count - 2)],
  ["line-list", () => 0], ["line-strip", () => 0], ["point-list", () => 0],
]);

function installGpu(watch, sampleInPhase, currentSample) {
  const pipelines = new WeakMap(), passes = new WeakMap();
  const device = globalThis.GPUDevice?.prototype;
  const encoder = globalThis.GPUCommandEncoder?.prototype;
  const pass = globalThis.GPURenderPassEncoder?.prototype;
  const queue = globalThis.GPUQueue?.prototype;

  function pipelineState(descriptor) {
    if (descriptor.fragment && !Array.isArray(descriptor.fragment.targets)) return undefined;
    return {
      topology: descriptor.primitive?.topology ?? "triangle-list",
      writesColor: Array.from(descriptor.fragment?.targets ?? [],
        (target) => target != null && (target.writeMask ?? 15) !== 0),
    };
  }

  watch(device, "createRenderPipeline", (_, [descriptor], pipeline) => {
    pipelines.set(pipeline, pipelineState(descriptor));
  });
  watch(device, "createRenderPipelineAsync", (_, [descriptor], result) => {
    const state = pipelineState(descriptor);
    void result.then((pipeline) => pipelines.set(pipeline, state), () => {});
  });
  watch(encoder, "beginRenderPass", (owner, [descriptor], nativePass) => {
    if (!Array.isArray(descriptor.colorAttachments)) return;
    passes.set(nativePass, { owner, slots: Array.from(descriptor.colorAttachments, Boolean), pipeline: undefined });
  });
  watch(pass, "setPipeline", (nativePass, [pipeline]) => {
    const state = passes.get(nativePass);
    if (state) state.pipeline = pipelines.get(pipeline);
  });

  function selectedDraw(nativePass) {
    const sample = sampleInPhase();
    if (!sample || sample.engine._currentRenderTarget !== sample.target) return;
    const state = passes.get(nativePass);
    if (!state || nativePass !== sample.engine._currentRenderPass) {
      addUnresolved(sample, sample.reasons, "untracked-webgpu-render-pass");
      return;
    }
    let record = sample.encoders.get(state.owner);
    if (!record) {
      record = counters();
      sample.encoders.set(state.owner, record);
      sample.pending.add(record);
    }
    sample.nativeCommands++;
    return { sample, state, record };
  }

  for (const key of ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"]) {
    const indexed = key.startsWith("drawIndexed"), indirect = key.endsWith("Indirect");
    watch(pass, key, (nativePass, [count, instances = 1]) => {
      const selected = selectedDraw(nativePass);
      if (!selected) return;
      const { sample, state, record } = selected;
      if (!state.slots.some(Boolean)) return;
      const pipe = state.pipeline;
      if (!pipe) return addUnresolved(record, sample.reasons, "untracked-webgpu-pipeline");
      if (!state.slots.some((slot, i) => slot && pipe.writesColor[i])) return;
      const triangleCount = gpuTopologies.get(pipe.topology);
      if (indirect || !triangleCount || (indexed && pipe.topology === "triangle-strip")) {
        return addUnresolved(record, sample.reasons, `unsupported-webgpu-${indirect ? key : pipe.topology}`);
      }
      if (!addDraw(record, integer(count) ? triangleCount(count) : NaN, instances)) {
        sample.reasons.add("invalid-webgpu-draw-count");
      }
    });
  }
  watch(pass, "executeBundles", (nativePass, [bundles]) => {
    const selected = sampleInPhase() && (!Array.isArray(bundles) || bundles.length !== 0) && selectedDraw(nativePass);
    if (selected?.state.slots.some(Boolean)) {
      addUnresolved(selected.record, selected.sample.reasons, "unsupported-webgpu-executeBundles");
    }
    const state = passes.get(nativePass);
    if (state) state.pipeline = undefined;
  });
  watch(encoder, "finish", (owner, _, commandBuffer) => {
    const sample = currentSample();
    const record = sample?.encoders.get(owner);
    if (record) sample.commandBuffers.set(commandBuffer, record);
  });
  watch(queue, "submit", (nativeQueue, [buffers]) => {
    const sample = currentSample();
    if (!sample || nativeQueue !== sample.engine._device?.queue) return;
    if (!Array.isArray(buffers)) {
      sample.reasons.add("untracked-webgpu-submit-sequence");
      return;
    }
    for (const buffer of buffers) {
      const record = sample.commandBuffers.get(buffer);
      if (!record) continue;
      if (!sample.pending.delete(record)) {
        sample.reasons.add("repeated-webgpu-command-buffer");
        continue;
      }
      sample.submittedCommandBuffers++;
      sample.triangles += record.triangles;
      sample.draws += record.draws;
      sample.unresolvedDraws += record.unresolvedDraws;
      if (!integer(sample.triangles)) sample.reasons.add("invalid-webgpu-frame-count");
    }
  });

  return {
    configure(sample) {
      if (!sample.engine.isWebGPU || sample.engine.compatibilityMode !== true || sample.engine.snapshotRendering ||
          !sample.engine._device?.queue) sample.reasons.add("unsupported-webgpu-engine-mode");
      sample.encoders = new WeakMap();
      sample.commandBuffers = new WeakMap();
      sample.pending = new Set();
    },
    target: ({ engine }) => engine._currentRenderTarget,
    complete(sample) {
      if (sample.pending.size) sample.reasons.add("unsubmitted-webgpu-draws");
    },
  };
}

function installGl(watch, sampleInPhase) {
  const prototype = globalThis.WebGL2RenderingContext?.prototype;
  const indexedMasks = new WeakSet(), extensions = new WeakSet(), elementBytes = new WeakMap();

  function canWriteColor(gl, sample) {
    if (gl.isEnabled(gl.RASTERIZER_DISCARD)) return false;
    for (let i = 0; i < (sample.target === null ? 1 : sample.maxBuffers); i++) {
      if (gl.getParameter(gl.DRAW_BUFFER0 + i) === gl.NONE) continue;
      const mask = indexedMasks.has(gl) ? gl.getIndexedParameter(gl.COLOR_WRITEMASK, i) : gl.getParameter(gl.COLOR_WRITEMASK);
      if (!mask || mask.length !== 4) {
        sample.reasons.add("untracked-webgl-color-mask");
        return false;
      }
      if (Array.prototype.some.call(mask, Boolean)) return true;
    }
    return false;
  }

  function indexedTriangles(gl, perSegment, count, type, offset) {
    const View = type === gl.UNSIGNED_BYTE ? Uint8Array : type === gl.UNSIGNED_SHORT ? Uint16Array :
      type === gl.UNSIGNED_INT ? Uint32Array : undefined;
    if (!View || !integer(offset)) return NaN;
    const stride = View.BYTES_PER_ELEMENT;
    if (offset % stride !== 0) return NaN;
    const buffer = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING);
    if (!buffer) return NaN;
    let bytes = elementBytes.get(buffer);
    const length = bytes?.length ?? gl.getBufferParameter(gl.ELEMENT_ARRAY_BUFFER, gl.BUFFER_SIZE);
    if (!integer(length) || offset + count * stride > length) return NaN;
    if (!bytes) {
      bytes = new Uint8Array(length);
      gl.getBufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, bytes);
      elementBytes.set(buffer, bytes);
    }
    const restart = 2 ** (stride * 8) - 1;
    const indices = new View(bytes.buffer, offset, count);
    let triangles = 0, start = 0;
    for (let i = 0; i < indices.length; i++) {
      if (indices[i] !== restart) continue;
      triangles += perSegment(i - start);
      start = i + 1;
    }
    return triangles + perSegment(indices.length - start);
  }

  function bufferChanged(gl, target) {
    const binding = target === gl.ELEMENT_ARRAY_BUFFER ? gl.ELEMENT_ARRAY_BUFFER_BINDING :
      target === gl.COPY_READ_BUFFER ? gl.COPY_READ_BUFFER_BINDING :
      target === gl.COPY_WRITE_BUFFER ? gl.COPY_WRITE_BUFFER_BINDING : undefined;
    if (binding !== undefined) elementBytes.delete(gl.getParameter(binding));
  }

  for (const method of ["bufferData", "bufferSubData", "copyBufferSubData"]) {
    watch(prototype, method, (gl, args) => bufferChanged(gl, args[method === "copyBufferSubData" ? 1 : 0]));
  }
  watch(prototype, "getExtension", (gl, [name], extension) => {
    if (!extension || extensions.has(extension)) return;
    extensions.add(extension);
    if (String(name).toLowerCase() === "oes_draw_buffers_indexed") indexedMasks.add(gl);
    for (const methods of [extension, Object.getPrototypeOf(extension)]) {
      for (const key of Object.getOwnPropertyNames(methods)) {
        if (!/^(?:multiDraw|draw(?:Arrays|Elements|RangeElements))/.test(key)) continue;
        if (typeof extension[key] !== "function" || methods !== methodOwner(extension, key)) continue;
        watch(extension, key, () => {
          const sample = sampleInPhase();
          if (sample?.gl !== gl || gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) !== sample.target) return;
          sample.nativeCommands++;
          if (canWriteColor(gl, sample)) addUnresolved(sample, sample.reasons, `unsupported-webgl-${key}`);
        }, false);
      }
    }
  });

  for (const key of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]) {
    const indexed = key !== "drawArrays" && key !== "drawArraysInstanced";
    const countOffset = key === "drawRangeElements" ? 3 : indexed ? 1 : 2;
    watch(prototype, key, (gl, args) => {
      const sample = sampleInPhase();
      if (sample?.gl !== gl) return;
      if (gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) !== sample.target) return;
      sample.nativeCommands++;
      if (!canWriteColor(gl, sample)) return;
      const mode = args[0], count = args[countOffset];
      const instances = key.endsWith("Instanced") ? args[countOffset + (indexed ? 3 : 1)] : 1;
      let triangles = NaN;
      if (integer(count)) {
        const perSegment = mode === gl.TRIANGLES ? (n) => Math.floor(n / 3) :
          mode === gl.TRIANGLE_STRIP || mode === gl.TRIANGLE_FAN ? (n) => Math.max(0, n - 2) : undefined;
        if (perSegment) {
          triangles = indexed ? indexedTriangles(gl, perSegment, count, args[countOffset + 1], args[countOffset + 2]) : perSegment(count);
        } else if ([gl.POINTS, gl.LINES, gl.LINE_STRIP, gl.LINE_LOOP].includes(mode)) triangles = 0;
      }
      if (!addDraw(sample, triangles, instances)) sample.reasons.add("unresolved-webgl-draw");
    });
  }

  return {
    configure(sample) {
      const gl = sample.engine._gl;
      if (sample.engine.isWebGPU || sample.engine.webGLVersion !== 2 || !prototype.isPrototypeOf(gl)) {
        sample.reasons.add("unsupported-webgl-engine-mode");
        return;
      }
      sample.gl = gl;
      sample.maxBuffers = gl.getParameter(gl.MAX_DRAW_BUFFERS);
      if (!integer(sample.maxBuffers) || sample.maxBuffers < 1) sample.reasons.add("untracked-webgl-draw-buffers");
      if (gl.getError() !== gl.NO_ERROR) sample.reasons.add("webgl-error-before-measurement");
    },
    target: ({ gl }) => gl?.getParameter(gl.DRAW_FRAMEBUFFER_BINDING),
    complete(sample) {
      const gl = sample.gl;
      if (gl && (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)) sample.reasons.add("webgl-submission-error");
    },
  };
}

/** Use in an isolated component, installed before creating the engine. */
export function installNativeCounter(backend) {
  if (backend !== "webgpu" && backend !== "webgl2") throw new Error(`Unsupported native backend ${backend}`);
  if (installed.has(backend)) throw new Error(`Native ${backend} counter already installed`);
  const hooks = [];
  let running, disposed = false;

  function watch(object, key, observe, inherited = true) {
    const owner = inherited ? methodOwner(object, key) : object;
    const descriptor = owner && Object.getOwnPropertyDescriptor(owner, key);
    const original = owner?.[key];
    if (typeof original !== "function") throw new Error(`Unavailable native ${backend} method ${key}`);
    const wrapper = function (...args) {
      let result;
      try { result = Reflect.apply(original, this, args); }
      catch (error) {
        running?.reasons.add(`native-call-error:${key}`);
        throw error;
      }
      if (disposed) return result;
      try { observe(this, args, result); }
      catch (error) {
        if (running) running.reasons.add(`native-observer-error:${key}`);
        else throw error;
      }
      return result;
    };
    Object.defineProperty(owner, key, { configurable: true, writable: true, ...descriptor, value: wrapper });
    hooks.push({ owner, key, wrapper, descriptor });
  }

  function restore() {
    for (const { owner, key, wrapper, descriptor } of hooks.reverse()) {
      if (owner[key] !== wrapper) continue;
      if (descriptor) Object.defineProperty(owner, key, descriptor);
      else Reflect.deleteProperty(owner, key);
    }
    hooks.length = 0;
  }

  function inPhase() {
    if (running?.inPhase && running.scene.activeCamera === running.camera &&
        running.engine.currentRenderPassId === running.passId && !running.scene._isInIntermediateRendering()) return running;
  }

  function result(sample) {
    const reasons = sample ? [...sample.reasons] : ["no-active-frame"];
    const valid = reasons.length === 0;
    return {
      valid, backend, triangles: valid ? sample.triangles : null, draws: sample?.draws ?? 0,
      unresolvedDraws: sample?.unresolvedDraws ?? 0, passes: sample?.passes ?? 0,
      nativeCommands: sample?.nativeCommands ?? 0, submittedCommandBuffers: sample?.submittedCommandBuffers ?? 0,
      reasons,
    };
  }

  let native;
  try { native = backend === "webgpu" ? installGpu(watch, inPhase, () => running) : installGl(watch, inPhase); }
  catch (error) { restore(); throw error; }
  installed.add(backend);

  function detach(sample) {
    for (const [observable, observer] of sample.observers) observable.remove(observer);
    sample.observers.length = 0;
    running = undefined;
  }

  return {
    start(scene, camera) {
      if (disposed || running) throw new Error(disposed ? "Native counter was disposed" : "A native sample is already open");
      const passId = camera?.outputRenderTarget?.renderPassId ?? camera?.renderPassId;
      const sample = { ...counters(), scene, camera, engine: scene.getEngine(), passId, reasons: new Set(),
        nativeCommands: 0, submittedCommandBuffers: 0, passes: 0, inPhase: false, observers: [] };
      running = sample;
      try {
        native.configure(sample);
        if (!integer(passId) || typeof scene._isInIntermediateRendering !== "function") {
          sample.reasons.add("untracked-camera-render-pass");
          return;
        }
        const before = scene.onBeforeDrawPhaseObservable, after = scene.onAfterDrawPhaseObservable;
        sample.observers.push([before, before.add(() => {
          if (scene.activeCamera !== camera || scene._isInIntermediateRendering()) return;
          if (sample.inPhase || sample.engine.currentRenderPassId !== passId) {
            sample.reasons.add("unexpected-camera-draw-phase");
            return;
          }
          sample.target = native.target(sample);
          sample.inPhase = true;
        }, -1, true)]);
        sample.observers.push([after, after.add(() => {
          if (!sample.inPhase) return;
          if (inPhase()) sample.passes++;
          else sample.reasons.add("unexpected-camera-draw-phase");
          sample.inPhase = false;
        })]);
      } catch (error) { detach(sample); throw error; }
    },
    finish() {
      const sample = running;
      if (!sample) return result(undefined);
      try {
        native.complete(sample);
        if (sample.passes !== 1 || sample.inPhase) sample.reasons.add("incomplete-main-camera-phase");
        if (!sample.nativeCommands) sample.reasons.add("missing-native-main-commands");
        if (sample.unresolvedDraws) sample.reasons.add("unresolved-native-commands");
        for (const { owner, key, wrapper } of hooks) {
          if (owner[key] !== wrapper) sample.reasons.add(`changed-native-hook:${key}`);
        }
        return result(sample);
      } finally { detach(sample); }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (running) detach(running);
      try { restore(); }
      finally { installed.delete(backend); }
    },
  };
}
