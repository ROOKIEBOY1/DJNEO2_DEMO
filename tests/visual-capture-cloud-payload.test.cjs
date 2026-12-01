const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeDeepSeekBody, parseDeepSeekResponse } = require('../entry/src/main/ets/core/domain/DeepSeekPayload.ets');
const { validateAgentAction, validateAgentResponse, agentObservationTimeoutMs } =
  require('../entry/src/main/ets/core/domain/AgentAction.ets');

function observation() {
  return { purpose: 'visual_capture_intent', requestId: 'event-intent', sessionId: 3,
    flightGeneration: 2, controlGeneration: 5, requestedAtMs: 1000,
    confirmedSubjectId: 12,
    context: { airborne: true, tracking: true, currentSubjectId: 12, referenceLabels: ['小羽', '小袁'] } };
}
function envelope(overrides = {}) {
  return { condition: '我挥手', captureDescription: '给我拍一组特写镜头',
    observationInstruction: '仅当拍摄主体挥手时，回复“事件已发生，开始运镜”。', actor: 'subject',
    command: { action: 'dolly_zoom', recipe: 'dolly_circle', zoom: 3, framing: '半身', retreat: true }, ...overrides };
}
function wire(content) {
  return JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] });
}

test('event dolly-circle preserves omitted options for existing App defaults and retains explicit choices', () => {
  const minimal = { action: 'dolly_zoom', recipe: 'dolly_circle' };
  const parsed = parseDeepSeekResponse(wire(envelope({ command: minimal })), observation(), 1100);
  assert.deepEqual(parsed.command, minimal);
  const { AppController } = require('../entry/src/main/ets/core/domain/AppController.ets');
  const controller = Object.create(AppController.prototype);
  assert.deepEqual(controller.subjectTaskIntent(parsed.command, observation()),
    { ...minimal, framing: '半身', zoom: 3, retreat: true });
  const explicit = { ...minimal, framing: '全身', zoom: 2, retreat: false };
  assert.deepEqual(parseDeepSeekResponse(wire(envelope({ command: explicit })), observation(), 1100).command, explicit);
  assert.deepEqual(controller.subjectTaskIntent(explicit, observation()), explicit);
});

async function withEventCloud(replies, body) {
  const previous = global.__neoKits, realNow = Date.now;
  const requests = [], sessions = []; let now = realNow();
  Date.now = () => now;
  const clock = { advance(ms) { now += ms; } };
  global.__neoKits = { ...previous,
    '@kit.ArkTS': { util: {
      TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) },
      Base64Helper: class { encodeToStringSync() { throw Error('event must remain text only'); } }
    } },
    '@kit.NetworkKit': { connection: { NetCap: { NET_CAPABILITY_INTERNET: 12 },
      getDefaultNet: async () => ({ netId: 100 }), getNetCapabilities: async () => ({ networkCap: [12] }),
      getConnectionProperties: async () => ({ interfaceName: 'hotspot0', linkAddresses: [] }) } },
    '@kit.RemoteCommunicationKit': { rcp: {
      Request: class { constructor(url, method, headers, content, _cookies, _range, configuration) {
        Object.assign(this, { url, method, headers, content, configuration });
      } },
      createSession: () => {
        const session = { close() {}, cancel() {}, fetch: async request => {
          const index = requests.length; requests.push(request);
          assert.ok(index < replies.length, 'cloud must not exceed its bounded retry count');
          const reply = typeof replies[index] === 'function' ? replies[index](clock) : replies[index];
          request.destination(new TextEncoder().encode(wire(reply)).buffer);
          return { statusCode: 200 };
        } };
        sessions.push(session); return session;
      }
    } },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {}, error() {} } }
  };
  const filename = require.resolve('../entry/src/main/ets/core/platform/CloudVlmClient.ets');
  const previousModule = require.cache[filename]; delete require.cache[filename]; let client;
  try {
    const { CloudVlmClient } = require(filename);
    client = new CloudVlmClient({ read: async () => 'fake-event-key' },
      { read: async () => { throw Error('event must not read reference photos'); } });
    await body({ client, requests, sessions, clock,
      obs: { ...observation(), requestedAtMs: now } });
  } finally {
    client?.close(); global.__neoKits = previous; Date.now = realNow;
    if (previousModule === undefined) delete require.cache[filename]; else require.cache[filename] = previousModule;
  }
}

test('HTTP 200 invalid event intent retries once in the same session and deadline with the original description', async () => {
  const missing = envelope(); delete missing.observationInstruction;
  const description = '当我打电话的时候给我拍一个特写镜头';
  await withEventCloud([clock => { clock.advance(700); return missing; }, envelope()], async ({client,requests,sessions,obs}) => {
    const result = await client.request(obs, description, () => true, obs.requestedAtMs + 4000);
    assert.equal(result.visualCapture.actor, 'subject'); assert.equal(requests.length, 2); assert.equal(sessions.length, 1);
    const bodies = requests.map(request => JSON.parse(request.content));
    for (const body of bodies) assert.equal(JSON.parse(body.messages[1].content[0].text).description, description);
    assert.notEqual(bodies[0].messages[0].content, bodies[1].messages[0].content, 'retry must add a diagnostic instruction');
    assert.match(bodies[1].messages[0].content, /observationInstruction/);
    assert.match(bodies[1].messages[0].content, /上次/); assert.match(bodies[1].messages[0].content, /重新/);
    const timeouts = requests.map(request => request.configuration.transfer.timeout.transferMs);
    assert.deepEqual(timeouts, [4000, 3300], 'retry uses remaining original time, not a renewed budget');
  });
});

function promptObjects(text) {
  const objects = [];
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    for (let end = text.indexOf('}', start); end >= 0; end = text.indexOf('}', end + 1)) {
      try { objects.push(JSON.parse(text.slice(start, end + 1))); break; } catch (_) {}
    }
  }
  return objects;
}

test('the event prompt produces a short self-contained phone-at-ear instruction with one fixed reply', () => {
  const prompt = JSON.parse(makeDeepSeekBody(observation(), '当我打电话时给我拍特写')).messages[0].content;
  const example = promptObjects(prompt).find(item => item.command?.recipe === 'dolly_circle');
  const instruction = example.observationInstruction;
  assert.match(instruction, /手机.*耳(边|旁)/);
  assert.match(instruction, /(?:仅当|只回复|仅回复)/);
  assert.match(instruction, /事件已发生，开始运镜/);
  assert.doesNotMatch(instruction, /拿起|位置|左侧|右侧|画面中央|事件命中|报告动作/);
  assert.ok(instruction.length <= 40);
  assert.match(prompt, /次数/);
  assert.match(prompt, /顺序/);
  assert.match(prompt, /持续时间/);
});

test('bounded event instructions are kept verbatim and a missing fixed reply or an oversized prompt gets one repair', async () => {
  const phrase = '事件已发生，开始运镜';
  const instruction = '仅当拍摄主体先挥手两次，再举起双手保持三秒时，回复“事件已发生，开始运镜”。';
  const command = { action: 'circle', radiusMeters: 4 };
  const corrected = envelope({ observationInstruction: instruction, command });
  const boundary = instruction.padStart(80, '甲');
  assert.equal(parseDeepSeekResponse(wire(envelope({ observationInstruction: boundary })), observation(), 1100)
    .visualCapture.observationInstruction, boundary);
  assert.equal(parseDeepSeekResponse(wire(envelope({ observationInstruction: '  ' + instruction + '\n' })), observation(), 1100)
    .visualCapture.observationInstruction, instruction, 'presentation and transmission share one normalized cloud instruction');
  const description = '当我先挥手两次，再举起双手保持三秒时，给我拍四米环绕';
  for (const invalid of [boundary + '。', '看到手机贴耳时报告。', phrase, '挥手时\n只回复“事件已发生，开始运镜”。']) {
    await withEventCloud([envelope({ observationInstruction: invalid }), corrected], async ({client, requests, obs}) => {
      const result = await client.request(obs, description, () => true);
      assert.equal(requests.length, 2);
      assert.deepEqual(result.command, command);
      assert.equal(result.visualCapture.observationInstruction, instruction);
      const body = JSON.parse(requests[1].content);
      assert.equal(JSON.parse(body.messages[1].content[0].text).description, description);
      const repair = body.messages[0].content.split('上次回包未通过校验。')[1];
      assert.match(repair, /observationInstruction/);
      assert.match(repair, /80/);
      assert.match(repair, /事件已发生，开始运镜/);
    });
  }
});

test('two event instructions missing the fixed reply fail without a third attempt', async () => {
  const incomplete = envelope({ observationInstruction: '手机贴在耳边' });
  await withEventCloud([incomplete, incomplete], async ({client, requests, obs}) => {
    await assert.rejects(client.request(obs, '当我打电话时给我拍特写', () => true), /事件拍摄指令/);
    assert.equal(requests.length, 2);
  });
});

test('event prompt equates both original phone phrasings and supplies complete parseable success and clarification examples', () => {
  for (const description of ['当我打电话的时候给我拍一个特写镜头', '我打电话的时候给我拍一个特写镜头']) {
    const body = JSON.parse(makeDeepSeekBody(observation(), description));
    assert.equal(JSON.parse(body.messages[1].content[0].text).description, description);
    const prompt = body.messages[0].content;
    assert.match(prompt, /(?:有无|有没有|带不带|省略|不含|没有|无需|可省略).{0,20}当|当.{0,20}(?:可省略|不影响|同一|相同|等价|均|都是)/);
    const examples = promptObjects(prompt);
    const success = examples.find(item => item.command?.action === 'dolly_zoom' && item.command.recipe === 'dolly_circle' &&
      typeof item.condition === 'string' && typeof item.observationInstruction === 'string');
    assert.ok(success, 'prompt must include a complete valid five-field success example');
    assert.equal(success.actor, 'subject'); assert.ok(success.captureDescription);
    assert.equal(success.command.framing, undefined); assert.equal(success.command.zoom, undefined);
    assert.equal(success.command.retreat, undefined); assert.equal(success.command.subjectId, undefined);
    assert.doesNotThrow(() => parseDeepSeekResponse(wire(success), observation(), 1100));
    const clarification = examples.find(item => item.action === 'none' && item.message);
    assert.ok(clarification, 'prompt must include a valid flat clarification example');
    assert.doesNotThrow(() => parseDeepSeekResponse(wire(clarification), observation(), 1100));
  }
});

for (const subjectId of [12, null]) {
  test(`an event command containing subjectId=${subjectId} is rejected and repaired once without copying response text into instructions`, async () => {
    const invalid = envelope({ command: { action: 'follow', subjectId },
      observationInstruction: 'UNTRUSTED_RESPONSE_SENTINEL' });
    await withEventCloud([invalid, envelope()], async ({client,requests,obs}) => {
      const result = await client.request(obs, '我打电话的时候给我拍一个特写镜头', () => true);
      assert.equal(result.command.subjectId, undefined); assert.equal(requests.length, 2);
      const system = JSON.parse(requests[1].content).messages[0].content;
      assert.match(system, /subjectId/); assert.match(system, /上次/); assert.match(system, /重新/);
      assert.doesNotMatch(requests[1].content, /UNTRUSTED_RESPONSE_SENTINEL/);
    });
  });
}

test('a valid clarification returns immediately without a protocol retry', async () => {
  const clarification = { action: 'none', message: '请明确要由谁做出动作' };
  await withEventCloud([clarification], async ({client,requests,obs}) => {
    assert.deepEqual((await client.request(obs, '等他那样时拍一个', () => true)).command, clarification);
    assert.equal(requests.length, 1);
  });
});

test('a second invalid event response fails with a concise parsing message and never starts a third request', async () => {
  const invalid = envelope(); delete invalid.observationInstruction;
  await withEventCloud([invalid, invalid], async ({client,requests,obs}) => {
    await assert.rejects(client.request(obs, '我打电话的时候给我拍一个特写镜头', () => true), /事件拍摄指令.*再说一次/);
    assert.equal(requests.length, 2);
  });
});

for (const invalidation of ['deadline', 'session']) {
  test(`an invalid event reply cannot retry after ${invalidation} invalidation`, async () => {
    let current = true;
    await withEventCloud([clock => {
      if (invalidation === 'deadline') clock.advance(1001); else current = false;
      return {};
    }], async ({client,requests,obs}) => {
      await assert.rejects(client.request(obs, '我打电话的时候给我拍一个特写镜头', () => current,
        obs.requestedAtMs + 1000), /过期|取消|会话|变化/);
      assert.equal(requests.length, 1);
    });
  });
}

test('ordinary protocol errors keep their existing no-retry behavior', async () => {
  await withEventCloud([{ action: 'none', message: 'invalid', extra: true }], async ({client,requests,obs}) => {
    await assert.rejects(client.request({ ...obs, purpose: undefined }, '核对当前口令', () => true));
    assert.equal(requests.length, 1);
  });
});

test('event intent payload is text only even when incidental images and local target metadata exist', () => {
  const obs = { ...observation(), frame: { jpeg: new ArrayBuffer(8), candidates: [{ id: 12 }], currentSubjectId: 12 } };
  const body = JSON.parse(makeDeepSeekBody(obs, '当小羽挥手时，给小羽拍一组特写镜头', 'not-an-image', 'private-reference'));
  assert.deepEqual(body.messages[1].content.map(part => part.type), ['text']);
  const input = JSON.parse(body.messages[1].content[0].text);
  assert.equal(input.description, '当小羽挥手时，给小羽拍一组特写镜头');
  assert.deepEqual(Object.keys(input), ['description']);
  assert.doesNotMatch(JSON.stringify(body), /private-reference|image_url|"confirmedSubjectId"/);
  const prompt = body.messages[0].content;
  assert.match(prompt, /visual_capture_intent/);
  assert.match(prompt, /captureDescription/);
  assert.match(prompt, /observationInstruction/);
  assert.match(prompt, /referenceLabel/);
  assert.match(prompt, /点选并确认主体/);
  assert.match(prompt, /挥手/);
  assert.match(prompt, /坐下/);
  assert.match(prompt, /scene/);
  assert.equal(agentObservationTimeoutMs(obs), 60000);
});

test('event intent parser freezes generic conditions and preserves task and actor without visual IDs', () => {
  for (const event of [envelope(), envelope({ condition: '我拿起手机打电话' }),
    envelope({ condition: '小羽坐下', captureDescription: '跟随小羽', command: { action: 'follow' } }),
    envelope({ condition: '有人走进画面', actor: 'scene', captureDescription: '环绕白衣服的人',
      command: { action: 'circle', radiusMeters: 3 } })]) {
    const response = parseDeepSeekResponse(wire(event), observation(), 1100);
    const { command, ...intent } = event;
    assert.deepEqual(response.command, command);
    assert.deepEqual(response.visualCapture, intent);
    validateAgentResponse(response, observation(), 3, 2, 1100);
  }
  const clarification = { action: 'none', message: '请明确动作由谁做，以及要执行哪种拍摄任务' };
  const response = parseDeepSeekResponse(wire(clarification), observation(), 1100);
  assert.deepEqual(response.command, clarification);
  assert.equal(response.visualCapture, undefined);
});

test('event intent rejects unknown or missing fields, unbounded text, unsupported tasks and any subject ID', () => {
  const valid = envelope();
  const missing = { ...valid }; delete missing.actor;
  for (const invalid of [null, [], {}, missing, { ...valid, extra: true },
    { ...valid, condition: '' }, { ...valid, condition: ' '.repeat(3) }, { ...valid, condition: 'x'.repeat(501) },
    { ...valid, captureDescription: 'x'.repeat(1001) }, { ...valid, observationInstruction: 'x'.repeat(3001) },
    { ...valid, observationInstruction: 4 }, { ...valid, actor: 'anyone' },
    { ...valid, command: { action: 'takeoff' } }, { ...valid, command: { action: 'photo' } },
    { ...valid, command: { action: 'dolly_zoom', subjectId: 12 } },
    { ...valid, command: { action: 'follow', subjectId: null } },
    { ...valid, command: { action: 'circle', radiusMeters: 99 } },
    { ...valid, command: { action: 'follow', referenceLabel: '小袁' } },
    { ...valid, command: { action: 'follow', referenceLabel: 'unknown' } },
    { action: 'none' }, { action: 'none', message: '' }, { action: 'none', message: 'x'.repeat(161) },
    { action: 'none', message: '请澄清', condition: '我挥手' }]) {
    assert.throws(() => parseDeepSeekResponse(wire(invalid), observation(), 1100));
  }
  assert.throws(() => parseDeepSeekResponse(wire(valid), observation(), 61001), /过期/);
  assert.throws(() => validateAgentResponse({ version: 2, requestId: 'event-intent', command: valid.command,
    visualCapture: { condition: '我挥手' } }, observation(), 3, 2, 1100));
});

test('trusted local tracking can bind a text-only subject flight action without weakening candidate validation', () => {
  const obs = { ...observation(), purpose: undefined };
  for (const action of ['dolly_zoom', 'circle', 'follow']) {
    validateAgentAction({ action, subjectId: 12 }, obs);
  }
  for (const untrusted of [{ ...obs, confirmedSubjectId: undefined },
    { ...obs, confirmedSubjectId: 13 }, { ...obs, context: { ...obs.context, tracking: false } },
    { ...obs, context: { ...obs.context, currentSubjectId: 13 } },
    { ...obs, frame: { candidates: [{ id: 13 }] } }]) {
    assert.throws(() => validateAgentAction({ action: 'follow', subjectId: 12 }, untrusted));
  }
  assert.throws(() => validateAgentAction({ action: 'photo', subjectId: 12 }, obs));
  assert.throws(() => validateAgentAction({ action: 'follow', subjectId: 12 }, observation()));
});

test('ordinary and pointing payloads retain their existing image and selection contracts', () => {
  const obs = { ...observation(), purpose: 'shoot_intent', confirmedSubjectId: 12,
    frame: { jpeg: new ArrayBuffer(4), candidates: [{ id: 12 }, { id: 13 }], currentSubjectId: 12 } };
  for (const pointing of [false, true]) {
    const current = { ...obs, spatialPointing: pointing, pointingMode: pointing ? 'explicit' : undefined };
    const body = JSON.parse(makeDeepSeekBody(current, '给白衣服的人拍滑动变焦', 'data:image/jpeg;base64,TEST'));
    assert.deepEqual(body.messages[1].content.map(part => part.type), ['text', 'image_url']);
    const input = JSON.parse(body.messages[1].content[0].text);
    assert.deepEqual(input.candidates, obs.frame.candidates);
    assert.equal(input.confirmedSubjectId, undefined);
    const command = pointing ? { action: 'follow', subjectId: 13, pointingSource: 'gesture',
      pointingActor: 12, pointingProjection: 'lateral' } : { action: 'follow', subjectId: 13 };
    assert.equal(parseDeepSeekResponse(wire(command), current, 1100).command.subjectId, 13);
  }
});

test('cloud event intent never reads reference photos or encodes incidental frame bytes', async () => {
  const previous = global.__neoKits;
  const requests = [];
  const reply = envelope();
  global.__neoKits = { ...previous,
    '@kit.ArkTS': { util: {
      TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) },
      Base64Helper: class { encodeToStringSync() { throw Error('event must not encode image bytes'); } }
    } },
    '@kit.NetworkKit': { connection: { NetCap: { NET_CAPABILITY_INTERNET: 12 },
      getDefaultNet: async () => ({ netId: 100 }), getNetCapabilities: async () => ({ networkCap: [12] }),
      getConnectionProperties: async () => ({ interfaceName: 'hotspot0', linkAddresses: [] }) } },
    '@kit.RemoteCommunicationKit': { rcp: {
      Request: class { constructor(url, method, headers, content, _cookies, _range, configuration) {
        Object.assign(this, { url, method, headers, content, configuration });
      } },
      createSession: () => ({ close() {}, fetch: async request => {
        requests.push(request);
        request.destination(new TextEncoder().encode(wire(reply)).buffer);
        return { statusCode: 200 };
      } })
    } },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {}, error() {} } }
  };
  const filename = require.resolve('../entry/src/main/ets/core/platform/CloudVlmClient.ets');
  const previousModule = require.cache[filename];
  delete require.cache[filename];
  let client;
  try {
    const { CloudVlmClient } = require(filename);
    client = new CloudVlmClient({ read: async () => 'fake-event-key' },
      { read: async () => { throw Error('event must not read reference photos'); } });
    const frame = { jpeg: new ArrayBuffer(4), candidates: [{ id: 12 }], currentSubjectId: 12 };
    const obs = { ...observation(), requestedAtMs: Date.now() - 30000, frame, referenceLabel: '小袁' };
    assert.equal((await client.request(obs, '当我挥手时给我拍特写', () => true)).visualCapture.actor, 'subject');
    assert.equal(requests.length, 1);
    assert.deepEqual(JSON.parse(requests[0].content).messages[1].content.map(part => part.type), ['text']);
  } finally {
    client?.close(); global.__neoKits = previous;
    if (previousModule === undefined) delete require.cache[filename];
    else require.cache[filename] = previousModule;
  }
});
