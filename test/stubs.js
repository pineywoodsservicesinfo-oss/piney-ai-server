// Preloaded into the server under test: replaces Resend and the Groq call, so nothing leaves this machine.
const Module = require('module');
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request !== 'resend') return load.call(this, request, ...rest);
  return { Resend: class { emails = { send: async (email) => { process.send({ email }); return {}; } }; } };
};

let offset = 0;
const now = Date.now;
Date.now = () => now() + offset;

// A message "REPLY:x" makes the fake model answer x; "ADVANCE" moves the clock forward two hours
global.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.groq.com/')) throw new Error(`Unexpected request: ${url}`);
  const { messages } = JSON.parse(options.body);
  process.send({ model: messages });
  const last = messages.at(-1).content;
  if (last === 'ADVANCE') offset += 2 * 60 * 60 * 1000;
  const content = last.startsWith('REPLY:') ? last.slice(6) : 'ok';
  return { json: async () => ({ choices: [{ message: { content } }] }) };
};
