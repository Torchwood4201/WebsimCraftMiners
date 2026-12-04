import { LocalLanguageModel } from './local-llm.js';

self.onmessage = async event => {
  const { text, hidden, sequenceLength, epochs, actionTraining, actionEpochs } = event.data;
  try {
    const model = new LocalLanguageModel(text, {
      hidden, sequenceLength, epochs, worker: false, cache: false,
      actionTraining, actionEpochs,
      onProgress: progress => self.postMessage({ progress }),
    });
    await model.training;
    const weights = {
      chars: model.chars.join(''),
      input: model.input, recurrent: model.recurrent, output: model.output,
      hiddenBias: model.hiddenBias, outputBias: model.outputBias,
    };
    self.postMessage({ weights }, [weights.input.buffer, weights.recurrent.buffer, weights.output.buffer,
      weights.hiddenBias.buffer, weights.outputBias.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error?.message || error) });
  }
};
