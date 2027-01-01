// Copyright (c) 2026 Herman van Hazendonk <github.com@herrie.org>
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

/*
	Smoke test over the stand-in palmbus: start() registers BOTH bus names on
	one process and wires the handlers onto the real bus.js runtime, exactly as
	the device launcher would. getDeviceProfile makes no network call, so it
	proves the deviceprofile name end to end; getAccountToken proves the
	accountservices name answers (NO_TOKEN, since nothing is signed in).
*/

const {test} = require('node:test');
const assert = require('node:assert');

const {start} = require('../service');
const {createPalmbus} = require('./palmbus');
const {createMemoryStore} = require('../lib/store');
const {quietLog} = require('./helpers');

test('both bus names answer on the bus', async () => {
	// systemservice answers deviceInfo/getPreferences for getDeviceProfile.
	const palmbus = createPalmbus(async (uri, args) => {
		if (uri.indexOf('com.palm.systemservice') !== -1) {
			return {returnValue: true, device_name: 'topaz', modelName: 'TouchPad'};
		}
		return {returnValue: true};
	});

	await start({palmbus, store: createMemoryStore(null), nduId: 'SMOKE-NDU', idleMs: 0, log: quietLog, exit: () => {}, transport: async () => ({status: 200, text: '{}'})});

	const dp = JSON.parse(await palmbus.request('com.palm.deviceprofile', 'getDeviceProfile', {}));
	assert.strictEqual(dp.returnValue, true);
	assert.strictEqual(dp.deviceInfo.nduId, 'SMOKE-NDU');

	const tok = JSON.parse(await palmbus.request('com.palm.accountservices', 'getAccountToken', {}));
	assert.strictEqual(tok.returnValue, false);
	assert.strictEqual(tok.errorCode, 'NO_TOKEN');
});

test('without a fixed id, getDeviceProfile gives the derived account id, not the platform nduId', async t => {
	const fs = require('node:fs');
	const os = require('node:os');
	const path = require('node:path');
	const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'communityaccount-svc-'));
	t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
	const palmbus = createPalmbus(async () => ({returnValue: true, device_name: 'sargo'}));
	const platform = '8160c5a0ff02abbdbdda41d4ec42385c58bbf874';
	await start({palmbus, store: createMemoryStore(null), readId: () => platform, deviceDir: path.join(dir, 'state'), idleMs: 0, log: quietLog,
		exit: () => {}, transport: async () => ({status: 200, text: '{}'})});
	const first = JSON.parse(await palmbus.request('com.palm.deviceprofile', 'getDeviceProfile', {}));
	const again = JSON.parse(await palmbus.request('com.palm.deviceprofile', 'getDeviceProfile', {}));
	assert.match(first.deviceInfo.nduId, /^[0-9a-f]{40}$/);
	assert.notStrictEqual(first.deviceInfo.nduId, platform);
	assert.strictEqual(again.deviceInfo.nduId, first.deviceInfo.nduId);
	assert.ok(fs.existsSync(path.join(dir, 'state', 'device-id.key')));
});

test('a device without an nduId has no id, and gets no sign-in or sign-up', async t => {
	const fs = require('node:fs');
	const os = require('node:os');
	const path = require('node:path');
	const {UNKNOWN} = require('../lib/nduid');
	const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'communityaccount-svc-'));
	t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
	const sent = [];
	const palmbus = createPalmbus(async () => ({returnValue: true}));
	await start({palmbus, store: createMemoryStore(null), readId: () => UNKNOWN, deviceDir: path.join(dir, 'state'),
		idleMs: 0, log: quietLog, exit: () => {}, transport: async (url) => {
			sent.push(url);
			return {status: 200, text: '{}'};
		}});
	const dp = JSON.parse(await palmbus.request('com.palm.deviceprofile', 'getDeviceProfile', {}));
	assert.strictEqual(dp.deviceInfo.nduId, '');
	const signIn = JSON.parse(await palmbus.request('com.palm.accountservices', 'authenticateAccount',
		{email: 'me@example.org', password: 'password1'}));
	assert.strictEqual(signIn.returnValue, false);
	assert.strictEqual(signIn.errorCode, 'DEVICE_ID_REQUIRED');
	const signUp = JSON.parse(await palmbus.request('com.palm.accountservices', 'createNovaAccount',
		{email: 'me@example.org', password: 'password1', firstName: 'Me'}));
	assert.strictEqual(signUp.returnValue, false);
	assert.strictEqual(signUp.errorCode, 'DEVICE_ID_REQUIRED');
	assert.deepStrictEqual(sent, [], 'nothing went to the server');
	assert.ok(!fs.existsSync(path.join(dir, 'state', 'device-id.key')), 'no key made for "Unknown"');
});

test('"no nduId" is asked again later; an nduId that was read is kept', async t => {
	const fs = require('node:fs');
	const os = require('node:os');
	const path = require('node:path');
	const {UNKNOWN} = require('../lib/nduid');
	const {ID_RETRY_MS} = require('../service');
	const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'communityaccount-svc-'));
	t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
	// nyx does not answer the first two times it is asked.
	const answers = [UNKNOWN, UNKNOWN, '8160c5a0ff02abbdbdda41d4ec42385c58bbf874'];
	let reads = 0;
	let clock = 1000000;
	const palmbus = createPalmbus(async () => ({returnValue: true}));
	await start({palmbus, store: createMemoryStore(null), deviceDir: path.join(dir, 'state'), idleMs: 0, log: quietLog,
		readId: () => answers[Math.min(reads++, answers.length - 1)], now: () => clock,
		exit: () => {}, transport: async () => ({status: 200, text: '{}'})});
	const idNow = async () => JSON.parse(await palmbus.request('com.palm.deviceprofile', 'getDeviceProfile', {})).deviceInfo.nduId;

	assert.strictEqual(await idNow(), '');
	assert.strictEqual(reads, 1);
	clock += ID_RETRY_MS - 1;
	assert.strictEqual(await idNow(), '');
	assert.strictEqual(reads, 1, 'asked again too soon: asking blocks the service');
	clock += 1;
	assert.strictEqual(await idNow(), '');
	assert.strictEqual(reads, 2);
	clock += ID_RETRY_MS;
	const id = await idNow();
	assert.match(id, /^[0-9a-f]{40}$/);
	assert.strictEqual(reads, 3);
	clock += 10 * ID_RETRY_MS;
	assert.strictEqual(await idNow(), id);
	assert.strictEqual(reads, 3, 'an nduId that was read is not asked for again');
});

test('an error reply names the error but carries no stack', async () => {
	const palmbus = createPalmbus(async () => ({returnValue: true}));
	await start({palmbus, store: createMemoryStore(null), nduId: 'X', idleMs: 0, log: quietLog,
		exit: () => {}, transport: async () => ({status: 200, text: '{}'})});
	const r = JSON.parse(await palmbus.request('com.palm.accountservices', 'getAccountToken', {}));
	assert.strictEqual(r.returnValue, false);
	assert.strictEqual(r.errorCode, 'NO_TOKEN');
	if ('exception' in r) {
		assert.ok(!/\n\s+at |\.js:\d+/.test(r.exception), 'a stack in the reply: ' + r.exception);
		assert.ok(r.exception.indexOf('/usr/palm') === -1 && r.exception.indexOf(__dirname) === -1);
	}
});

test('the start-up line names no device id and no code', async () => {
	const lines = [];
	const log = {log: l => lines.push(String(l)), warn() {}, error() {}};
	const palmbus = createPalmbus(async () => ({returnValue: true}));
	await start({palmbus, store: createMemoryStore(null), nduId: 'SECRET-ID-123', idleMs: 0, log,
		exit: () => {}, transport: async () => ({status: 200, text: '{}'})});
	const up = lines.find(l => / up \(/.test(l));
	assert.ok(up, lines.join('\n'));
	assert.ok(up.indexOf('SECRET-ID-123') === -1 && up.indexOf('=>') === -1, up);
});
