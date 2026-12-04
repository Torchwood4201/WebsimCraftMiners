// A small character-level recurrent language model implemented locally.
// It trains from the supplied book and supervised actions; no hosted model.

// Alex can be created more than once as the player changes worlds or modes.
// Keep his expensive from-scratch training work serialized across instances.
let activeTraining = null;
const trainingQueue = [];
const queuedTrainingByKey = new Map();
const MAIN_QUEUE_LIMIT = 54;

function rejectDroppedJob(queue, limit, job) {
  if (queue.length >= limit) {
    const dropped = queue.shift();
    const error = new Error('Alex training queue is full; the oldest queued job was dropped.');
    error.code = 'ALEX_TRAINING_QUEUE_FULL';
    dropped.reject(error);
  }
  queue.push(job);
}

function runNextTraining() {
  if (activeTraining) return;
  const job = trainingQueue.shift();
  if (!job) return;

  let worker;
  try {
    worker = new Worker(new URL('./train-worker.js', import.meta.url), { type: 'module' });
  } catch (error) {
    job.reject(error);
    runNextTraining();
    return;
  }

  const current = { worker, job };
  activeTraining = current;
  const finish = (error, weights) => {
    if (activeTraining !== current) return;
    worker.terminate();
    activeTraining = null;
    if (error) job.reject(error);
    else job.resolve(weights);
    runNextTraining();
  };

  worker.onmessage = event => {
    if (event.data.progress != null) {
      job.onProgress?.(event.data.progress);
      return;
    }
    if (event.data.weights) finish(null, event.data.weights);
    else if (event.data.error) finish(new Error(event.data.error));
  };
  worker.onerror = event => finish(new Error(event.message || 'Alex training worker failed.'));
  worker.onmessageerror = () => finish(new Error('Could not read Alex training worker response.'));
  try { worker.postMessage(job.payload); }
  catch (error) { finish(error); }
}

function enqueueTraining(payload, onProgress, key = '') {
  const existing = key && queuedTrainingByKey.get(key);
  if (existing) {
    if (onProgress) existing.progressListeners.add(onProgress);
    return existing.promise;
  }

  let resolvePromise, rejectPromise;
  const promise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  const job = {
    payload,
    progressListeners: new Set(onProgress ? [onProgress] : []),
    promise,
    onProgress: progress => {
      for (const listener of job.progressListeners) {
        try { listener(progress); } catch (error) { console.error('Alex training progress callback failed:', error); }
      }
    },
    resolve: weights => {
      if (key) queuedTrainingByKey.delete(key);
      resolvePromise(weights);
    },
    reject: error => {
      if (key) queuedTrainingByKey.delete(key);
      rejectPromise(error);
    },
  };
  if (key) queuedTrainingByKey.set(key, job);
  rejectDroppedJob(trainingQueue, MAIN_QUEUE_LIMIT, job);
  runNextTraining();
  return promise;
}

export class LocalLanguageModel {
  constructor(text, { hidden = 32, sequenceLength = 48, epochs = 1, actionTraining = '', actionEpochs = 0, worker = true, cache = true, onProgress = null } = {}) {
    this.text = text;
    this.chars = [...new Set(text)];
    this.toId = new Map(this.chars.map((char, id) => [char, id]));
    this.vocab = this.chars.length;
    this.hidden = hidden;
    this.sequenceLength = sequenceLength;
    this.ready = false;
    this.error = null;
    this.progress = 0;
    this.cacheEnabled = cache;
    this.onProgress = onProgress;
    this.actionTraining = actionTraining;
    this.actionEpochs = actionEpochs;
    this._initWeights();
    this.cacheKey = this._cacheKey(text, hidden, sequenceLength, epochs, actionTraining, actionEpochs);
    this.training = this._restoreOrTrain(epochs, worker).then(() => this, error => {
      this.error = error;
      throw error;
    });
  }

  _cacheKey(text, hidden, sequenceLength, epochs, actionTraining, actionEpochs) {
    let hash = 2166136261;
    const source = `${text}\n${actionTraining}`;
    for (let i = 0; i < source.length; i++) {
      hash ^= source.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `alex-local-llm-v7-${hidden}-${sequenceLength}-${epochs}-${actionEpochs}-${(hash >>> 0).toString(36)}`;
  }

  _setWeights(saved) {
    if (saved?.chars !== this.chars.join('') || saved.input?.length !== this.input.length ||
        saved.recurrent?.length !== this.recurrent.length || saved.output?.length !== this.output.length ||
        saved.hiddenBias?.length !== this.hiddenBias.length || saved.outputBias?.length !== this.outputBias.length) return false;
    this.input.set(saved.input); this.recurrent.set(saved.recurrent); this.output.set(saved.output);
    this.hiddenBias.set(saved.hiddenBias); this.outputBias.set(saved.outputBias);
    return true;
  }

  async _restoreOrTrain(epochs, allowWorker) {
    if (this.cacheEnabled) {
      try {
        const saved = JSON.parse(localStorage.getItem(this.cacheKey) || 'null');
        if (this._setWeights(saved)) { this.ready = true; this.progress = 1; return; }
      } catch { /* Storage may be disabled or full. */ }
    }

    let loaded = false, fineTunedInWorker = false, fromBundle = false;
    try {
      const response = await fetch(new URL('../../uploads/alex-default-weights.json', import.meta.url));
      if (response.ok) {
        const bundled = await response.json();
        if (bundled.corpusHash === this._corpusHash(this.text) && this._setWeights(bundled)) {
          loaded = true; fromBundle = true;
          fineTunedInWorker = bundled.actionTrainingHash === this._corpusHash(this.actionTraining) &&
            bundled.actionEpochs === this.actionEpochs;
        }
      }
    } catch { /* A missing or stale bundled checkpoint falls through to training. */ }

    if (!loaded && allowWorker && typeof Worker !== 'undefined') {
      try {
        loaded = this._setWeights(await this._trainInWorker(epochs));
        fineTunedInWorker = loaded;
      }
      catch (error) {
        // A deliberately evicted queued job should not bypass the queue and
        // start another CPU-bound training run on the main thread.
        if (error?.code === 'ALEX_TRAINING_QUEUE_FULL') throw error;
        /* A worker startup failure falls through to local training. */
      }
    }
    if (!loaded) await this._train(epochs);
    if (this.actionTraining && this.actionEpochs > 0 && !fineTunedInWorker)
      await this._fineTuneActions(this.actionTraining, this.actionEpochs);
    this.ready = true;
    this.progress = 1;
    // A 512-unit model serializes to several MB, over the localStorage quota. Weights that
    // came straight from the bundled file are re-read from the HTTP cache, so don't copy them.
    if (this.cacheEnabled && !(fromBundle && fineTunedInWorker)) this._saveCache();
  }

  _weightData() {
    return { chars: this.chars.join(''), input: Array.from(this.input), recurrent: Array.from(this.recurrent),
      output: Array.from(this.output), hiddenBias: Array.from(this.hiddenBias), outputBias: Array.from(this.outputBias) };
  }

  _saveCache() {
    try { localStorage.setItem(this.cacheKey, JSON.stringify(this._weightData())); }
    catch { /* Cache failure must not prevent Alex from running. */ }
  }

  _trainInWorker(epochs) {
    return enqueueTraining({
      text: this.text, hidden: this.hidden, sequenceLength: this.sequenceLength, epochs,
      actionTraining: this.actionTraining, actionEpochs: this.actionEpochs,
    }, progress => {
      this.progress = progress;
      this.onProgress?.(progress);
    }, this.cacheKey);
  }

  _corpusHash(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    return (hash >>> 0).toString(36);
  }

  _initWeights() {
    const v = this.vocab, h = this.hidden;
    this.input = new Float32Array(h * v);
    this.recurrent = new Float32Array(h * h);
    this.output = new Float32Array(v * h);
    this.hiddenBias = new Float32Array(h);
    this.outputBias = new Float32Array(v);
    let seed = 0x41e7;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; };
    const init = (array, scale) => { for (let i = 0; i < array.length; i++) array[i] = rand() * scale; };
    init(this.input, Math.sqrt(1 / v));
    init(this.recurrent, Math.sqrt(1 / h));
    init(this.output, Math.sqrt(1 / h));
  }

  async _train(epochs) {
    const ids = Array.from(this.text, char => this.toId.get(char));
    const size = this.sequenceLength;
    for (let epoch = 0; epoch < epochs; epoch++) {
      for (let start = 0; start + 1 < ids.length; start += size) {
        this._trainSequence(ids.slice(start, Math.min(start + size + 1, ids.length)));
        if (start && start % (size * 12) === 0) {
          this.progress = (epoch + start / ids.length) / epochs;
          this.onProgress?.(this.progress);
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
    }
  }

  async _fineTuneActions(trainingText, epochs) {
    const rows = [...trainingText.matchAll(/INPUT:([A-Za-z])([A-Z])/g)];
    if (!rows.length) throw new Error('Alex action training data is empty.');
    const actionTokenIds = [...new Set(rows.map(match => this.toId.get(match[2])))];
    if (actionTokenIds.some(id => id == null)) throw new Error('Alex action token is outside the model vocabulary.');
    const examples = rows.map(match => {
      const prompt = `INPUT:${match[1]}`;
      const ids = Array.from(`${prompt}${match[2]}`, char => this.toId.get(char));
      if (ids.some(id => id == null)) throw new Error('Alex action data contains a character outside the model vocabulary.');
      return { ids, lossStart: prompt.length };
    });
    const order = examples.map((_, index) => index);
    let seed = 0x41e7;
    for (let epoch = 0; epoch < epochs; epoch++) {
      for (let i = order.length - 1; i > 0; i--) {
        seed = (seed * 16807) % 2147483647;
        const j = seed % (i + 1); [order[i], order[j]] = [order[j], order[i]];
      }
      for (const index of order) {
        const example = examples[index];
        this._trainSequence(example.ids, example.lossStart, actionTokenIds, 0.1);
      }
      this.progress = 0.5 + (epoch + 1) / epochs * 0.5;
      this.onProgress?.(this.progress);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  _trainSequence(seq, lossStart = 0, allowedOutputIds = null, rateScale = 1) {
    if (seq.length < 2) return;
    const v = this.vocab, h = this.hidden, n = seq.length - 1;
    const states = new Array(n + 1); states[0] = new Float32Array(h);
    const probs = new Array(n);
    for (let t = 0; t < n; t++) {
      const prev = states[t], next = new Float32Array(h), token = seq[t];
      for (let j = 0; j < h; j++) {
        let sum = this.hiddenBias[j] + this.input[j * v + token];
        const row = j * h;
        for (let k = 0; k < h; k++) sum += this.recurrent[row + k] * prev[k];
        next[j] = Math.tanh(sum);
      }
      states[t + 1] = next;
      const logits = new Float32Array(v); let max = -Infinity;
      for (let c = 0; c < v; c++) {
        let sum = this.outputBias[c], row = c * h;
        for (let j = 0; j < h; j++) sum += this.output[row + j] * next[j];
        logits[c] = sum; if (sum > max) max = sum;
      }
      let total = 0;
      const constrained = allowedOutputIds && t === lossStart - 1;
      if (constrained) {
        max = -Infinity;
        for (const id of allowedOutputIds) if (logits[id] > max) max = logits[id];
        for (const id of allowedOutputIds) { logits[id] = Math.exp(logits[id] - max); total += logits[id]; }
        for (const id of allowedOutputIds) logits[id] /= total;
      } else {
        for (let c = 0; c < v; c++) { logits[c] = Math.exp(logits[c] - max); total += logits[c]; }
        for (let c = 0; c < v; c++) logits[c] /= total;
      }
      probs[t] = logits;
    }

    const gi = new Float32Array(this.input.length), gr = new Float32Array(this.recurrent.length);
    const go = new Float32Array(this.output.length), ghb = new Float32Array(h), gob = new Float32Array(v);
    let carry = new Float32Array(h);
    for (let t = n - 1; t >= 0; t--) {
      const p = probs[t], state = states[t + 1], prev = states[t];
      const dh = carry.slice();
      if (t >= lossStart - 1) {
        const outputIds = allowedOutputIds && t === lossStart - 1 ? allowedOutputIds : null;
        const updateOutput = c => {
          const error = p[c] - (c === seq[t + 1] ? 1 : 0), row = c * h;
          gob[c] += error;
          for (let j = 0; j < h; j++) { go[row + j] += error * state[j]; dh[j] += this.output[row + j] * error; }
        };
        if (outputIds) for (const c of outputIds) updateOutput(c);
        else for (let c = 0; c < v; c++) updateOutput(c);
      }
      const back = new Float32Array(h), token = seq[t];
      for (let j = 0; j < h; j++) {
        const delta = dh[j] * (1 - state[j] * state[j]);
        ghb[j] += delta; gi[j * v + token] += delta;
        const row = j * h;
        for (let k = 0; k < h; k++) { gr[row + k] += delta * prev[k]; back[k] += this.recurrent[row + k] * delta; }
      }
      carry = back;
    }
    const rate = (lossStart ? 0.01 : 0.08) * rateScale / Math.max(1, lossStart ? n - lossStart + 1 : n);
    const apply = (weights, grad) => { for (let i = 0; i < weights.length; i++) weights[i] -= rate * Math.max(-4, Math.min(4, grad[i])); };
    apply(this.input, gi); apply(this.recurrent, gr); apply(this.output, go);
    apply(this.hiddenBias, ghb); apply(this.outputBias, gob);
  }

  _step(char, state) {
    const v = this.vocab, h = this.hidden;
    const token = this.toId.get(char) ?? this.toId.get(' ') ?? 0;
    const next = new Float32Array(h);
    for (let j = 0; j < h; j++) {
      let sum = this.hiddenBias[j] + this.input[j * v + token], row = j * h;
      for (let k = 0; k < h; k++) sum += this.recurrent[row + k] * state[k];
      next[j] = Math.tanh(sum);
    }
    const logits = new Float32Array(v); let max = -Infinity;
    for (let c = 0; c < v; c++) {
      let sum = this.outputBias[c], row = c * h;
      for (let j = 0; j < h; j++) sum += this.output[row + j] * next[j];
      logits[c] = sum; if (sum > max) max = sum;
    }
    let total = 0;
    for (let c = 0; c < v; c++) { logits[c] = Math.exp(logits[c] - max); total += logits[c]; }
    for (let c = 0; c < v; c++) logits[c] /= total;
    return { state: next, probabilities: logits };
  }

  generate(context, maxChars = 180, temperature = 0.8, allowedCharacters = null) {
    if (!this.ready) return '';
    const allowedIds = allowedCharacters ? [...new Set(allowedCharacters.map(char => this.toId.get(char)).filter(id => id != null))] : null;
    let state = new Float32Array(this.hidden);
    let probabilities = null;
    // The prompt contains the complete live observation. Keep enough context
    // to condition decisions on the whole state, rather than only its tail.
    for (const char of context.slice(-this.sequenceLength)) {
      const result = this._step(char, state);
      state = result.state; probabilities = result.probabilities;
    }
    if (!probabilities) probabilities = this._step(' ', state).probabilities;
    let output = '';
    for (let i = 0; i < maxChars; i++) {
      let token = 0;
      if (temperature <= 0) {
        if (allowedIds?.length) {
          token = allowedIds[0];
          for (const id of allowedIds) if (probabilities[id] > probabilities[token]) token = id;
        } else for (let j = 1; j < probabilities.length; j++) if (probabilities[j] > probabilities[token]) token = j;
      } else {
        const ids = allowedIds?.length ? allowedIds : probabilities.map((_, id) => id);
        let total = 0;
        for (const id of ids) total += Math.pow(probabilities[id], 1 / temperature);
        let pick = Math.random() * total;
        token = ids[ids.length - 1];
        for (const id of ids) {
          pick -= Math.pow(probabilities[id], 1 / temperature);
          if (pick <= 0) { token = id; break; }
        }
      }
      const char = this.chars[token]; output += char;
      if (char === '\n' && output.length > 1) break;
      const result = this._step(char, state); state = result.state; probabilities = result.probabilities;
    }
    return output;
  }

}
