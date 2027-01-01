// Copyright (c) 2026 Herman van Hazendonk <github.com@herrie.org>
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const {test} = require('node:test');
const assert = require('node:assert');

const {createServer} = require('../lib/server');
const {createDevice} = require('../lib/device');
const {createMemoryStore} = require('../lib/store');
const {createHandlers} = require('../lib/handlers');
const {quietLog, fakePc, fakeTransport, fakeAccounts, fakeSystem} = require('./helpers');

function makeRig({routes = {}, token = null} = {}) {
	const accounts = fakeAccounts();
	const pc = fakePc({
		'com.palm.service.accounts': accounts,
		'com.palm.systemservice': fakeSystem()
	});
	const transport = fakeTransport(routes);
	const server = createServer({transport, log: quietLog});
	const device = createDevice({pc, nduId: 'NDU123', log: quietLog});
	const store = createMemoryStore(token);
	const handlers = createHandlers({pc, server, store, device, log: quietLog});
	return {handlers, accounts, store, transport, pc};
}

test('getDeviceProfile returns the nduId and device name', async () => {
	const {handlers} = makeRig();
	const r = await handlers.deviceprofile.getDeviceProfile();
	assert.strictEqual(r.returnValue, true);
	assert.strictEqual(r.deviceInfo.nduId, 'NDU123');
	assert.strictEqual(r.deviceInfo.deviceName, 'Mandy phone');
});

test('getDeviceProfile names the device as LuneOS does: model, OS release, short name', async () => {
	const pc = fakePc({
		'com.palm.systemservice': {
			'deviceInfo/query': () => ({returnValue: true, device_name: 'bluejay'}),
			'osInfo/query': () => ({returnValue: true, webos_name: 'LuneOS', webos_release: '1.0',
				core_os_name: 'Rockhopper', core_os_release: '1.0-wrynose-unofficial'}),
			getPreferences: () => ({returnValue: true})
		},
		'com.palm.preferences': {
			'systemProperties/Get': ({key}) => ({returnValue: true, [key]: {
				'com.palm.properties.deviceName': 'Google Pixel 6a',
				'com.palm.properties.deviceNameShort': 'Pixel 6a'
			}[key]})
		}
	});
	const device = createDevice({pc, nduId: 'NDU123', log: quietLog});
	const {deviceInfo} = await device.getDeviceProfile();
	assert.strictEqual(deviceInfo.deviceModel, 'Google Pixel 6a');
	assert.strictEqual(deviceInfo.firmwareVersion, 'LuneOS 1.0 (Rockhopper 1.0-wrynose-unofficial)');
	assert.strictEqual(deviceInfo.deviceName, 'Pixel 6a');
	const params = device.getDeviceParams(deviceInfo);
	assert.strictEqual(params.deviceModel, 'Google Pixel 6a');
	assert.strictEqual(params.firmwareVersion, 'LuneOS 1.0 (Rockhopper 1.0-wrynose-unofficial)');
	assert.strictEqual(params.nduID, 'NDU123');
});

// A profile rig: what each service says, by method; a missing one fails the call.
function profileOf({system = {}, properties} = {}) {
	const services = {
		'com.palm.systemservice': Object.assign({
			'deviceInfo/query': () => ({returnValue: true, device_name: 'bluejay', modelName: 'bluejay',
				platformVersion: '1.0'})
		}, system)
	};
	if (properties) {
		services['com.palm.preferences'] = {
			'systemProperties/Get': ({key}) => ({returnValue: true, [key]: properties[key]})
		};
	}
	return createDevice({pc: fakePc(services), nduId: 'NDU123', log: quietLog}).getDeviceProfile();
}

const PIXEL = {
	'com.palm.properties.deviceName': 'Google Pixel 6a',
	'com.palm.properties.deviceNameShort': 'Pixel 6a'
};

test('getDeviceProfile: the name the user gave the device comes before the short model name', async () => {
	const {deviceInfo} = await profileOf({properties: PIXEL,
		system: {getPreferences: () => ({returnValue: true, deviceName: '  Mandy phone '})}});
	assert.strictEqual(deviceInfo.deviceName, 'Mandy phone');
	assert.strictEqual(deviceInfo.deviceModel, 'Google Pixel 6a');
});

test('getDeviceProfile: a user name of nothing but spaces is no name', async () => {
	const {deviceInfo} = await profileOf({properties: PIXEL,
		system: {getPreferences: () => ({returnValue: true, deviceName: '   '})}});
	assert.strictEqual(deviceInfo.deviceName, 'Pixel 6a');
});

test('getDeviceProfile: without the properties and osInfo, what deviceInfo says stays', async () => {
	// No com.palm.preferences at all, osInfo failing, no user name.
	const {deviceInfo} = await profileOf({system: {
		'osInfo/query': () => {
			throw new Error('osInfo is down');
		}
	}});
	assert.strictEqual(deviceInfo.deviceModel, 'bluejay');
	assert.strictEqual(deviceInfo.firmwareVersion, '1.0');
	assert.strictEqual(deviceInfo.deviceName, 'bluejay');
	assert.strictEqual(deviceInfo.nduId, 'NDU123');
});

test('getDeviceProfile: osInfo with only part of the release still names it', async () => {
	const {deviceInfo} = await profileOf({system: {
		'osInfo/query': () => ({returnValue: true, webos_name: 'LuneOS', webos_release: ' '})
	}});
	assert.strictEqual(deviceInfo.firmwareVersion, 'LuneOS');
});

test('getDeviceProfile: a service that never answers costs its own value, not the profile', async () => {
	// As bus.js does it: a call given a timeout fails when it runs out; one
	// given none waits for ever. luna-prefs and osInfo never answer here.
	const asked = [];
	const pc = {
		call(uri, method, args, opts) {
			asked.push({method, timeoutMs: opts && opts.timeoutMs});
			if (method === 'deviceInfo/query') {
				return Promise.resolve({returnValue: true, device_name: 'bluejay', platformVersion: '1.0'});
			}
			if (method === 'getPreferences') {
				return Promise.resolve({returnValue: true});
			}
			return new Promise((resolve, reject) => {
				if (opts && opts.timeoutMs) {
					setTimeout(() => reject(new Error(uri + ': no reply in ' + opts.timeoutMs + ' ms')), opts.timeoutMs);
				}
			});
		}
	};
	const device = createDevice({pc, nduId: 'NDU123', log: quietLog, timeoutMs: 20});
	const {deviceInfo} = await device.getDeviceProfile();
	assert.strictEqual(deviceInfo.deviceModel, 'bluejay');
	assert.strictEqual(deviceInfo.firmwareVersion, '1.0');
	assert.strictEqual(deviceInfo.deviceName, 'bluejay');
	assert.strictEqual(asked.length, 5);
	for (const a of asked) {
		assert.strictEqual(a.timeoutMs, 20, a.method + ' was left to wait for ever');
	}
});

test('the profile calls get a few seconds by default', () => {
	const {PROFILE_TIMEOUT_MS} = require('../lib/device');
	assert.ok(PROFILE_TIMEOUT_MS >= 1000 && PROFILE_TIMEOUT_MS <= 10000);
});

test('sign in: authenticates, creates the local account, saves the token', async () => {
	const rig = makeRig({
		routes: {
			authenticateFromDevice: (body) => {
				assert.strictEqual(body.InAuthenticateFromDevice.accountAlias, 'me@example.org');
				assert.strictEqual(body.InAuthenticateFromDevice.device.nduID, 'NDU123');
				return {AuthenticateInfoEx: {accountAlias: 'me@example.org', accountUsername: 'mandy', token: 'TK-1', accountState: 'A', displayName: 'Mandy'}};
			}
		}
	});
	const r = await rig.handlers.accountservices.authenticateAccount({email: 'me@example.org', password: 'pw', application: 'ACCT_SRV'});
	assert.strictEqual(r.returnValue, true);

	// Local palmprofile account created, named after the member.
	assert.strictEqual(rig.accounts.state.created.length, 1);
	assert.strictEqual(rig.accounts.state.created[0].username, 'Mandy');
	assert.strictEqual(rig.accounts.state.created[0].templateId, 'com.palm.palmprofile');

	// Token saved and served to other apps.
	const tok = await rig.handlers.accountservices.getAccountToken();
	assert.strictEqual(tok.token, 'TK-1');
	assert.strictEqual(tok.accountAlias, 'me@example.org');
	assert.strictEqual(tok.accountUsername, 'mandy');
});

test('getAccountToken without a token fails with NO_TOKEN', async () => {
	const {handlers} = makeRig();
	await assert.rejects(() => handlers.accountservices.getAccountToken(), e => e.errorCode === 'NO_TOKEN');
});

test('sign in renames an existing palmprofile account instead of making a second', async () => {
	const rig = makeRig({routes: {authenticateFromDevice: () => ({AuthenticateInfoEx: {accountAlias: 'me@x', token: 'TK', displayName: 'Renamed'}})}});
	rig.accounts.state.accounts.push({_id: 'acct-0', templateId: 'com.palm.palmprofile', username: 'LuneOS'});
	await rig.handlers.accountservices.authenticateAccount({email: 'me@x', password: 'pw'});
	assert.strictEqual(rig.accounts.state.created.length, 0, 'no new account');
	assert.strictEqual(rig.accounts.state.accounts[0].username, 'Renamed', 'existing account renamed');
});

test('getAggregatedAccountInfo uses the token and self-heals the username cache', async () => {
	const rig = makeRig({
		token: {alias: 'me@x', username: 'old', token: 'TK'},
		routes: {
			getAccountInfoAggregate: (body) => {
				assert.strictEqual(body.InAccountInfoAggretate.token, 'TK');
				return {OutAccountInfoAggregate: {accountInfo: {username: 'new-handle'}, accountDevices: [{nduId: 'NDU123'}]}};
			}
		}
	});
	const out = await rig.handlers.accountservices.getAggregatedAccountInfo({locale: 'en_US'});
	assert.ok(out.accountInfo);
	assert.strictEqual(out.accountInfo.username, 'new-handle');
	assert.strictEqual((await rig.store.get()).username, 'new-handle', 'local cache refreshed');
});

test('a backend JSONException becomes a thrown error', async () => {
	const rig = makeRig({
		token: {alias: 'me@x', token: 'TK'},
		routes: {getAccountInfoAggregate: () => ({JSONException: {errorCode: 'PAMS1106', errorText: 'no account'}})}
	});
	await assert.rejects(() => rig.handlers.accountservices.getAggregatedAccountInfo({}), e => e.errorCode === 'PAMS1106');
});

test('syncDeviceName pushes the name and returns the assigned one', async () => {
	const rig = makeRig({
		token: {alias: 'me@x', token: 'TK'},
		routes: {
			assignDeviceName: (body) => {
				assert.strictEqual(body.InAssignDeviceName.nduId, 'NDU123');
				assert.strictEqual(body.InAssignDeviceName.authToken, 'TK');
				return {InAssignDeviceName: {assignedName: 'Mandy phone (2)'}};
			}
		}
	});
	const r = await rig.handlers.accountservices.syncDeviceName();
	assert.strictEqual(r.deviceName, 'Mandy phone (2)');
});

test('syncDeviceName is best-effort: a server error still returns the local name', async () => {
	const rig = makeRig({
		token: {alias: 'me@x', token: 'TK'},
		routes: {assignDeviceName: () => ({__status: 500})}
	});
	const r = await rig.handlers.accountservices.syncDeviceName();
	assert.strictEqual(r.returnValue, true);
	assert.strictEqual(r.deviceName, 'Mandy phone');
});

test('syncDeviceName sends nothing for a device without an id', async () => {
	const accounts = fakeAccounts();
	const pc = fakePc({'com.palm.service.accounts': accounts, 'com.palm.systemservice': fakeSystem()});
	const transport = fakeTransport({});
	const server = createServer({transport, log: quietLog});
	const device = createDevice({pc, nduId: () => '', log: quietLog});
	const handlers = createHandlers({pc, server, store: createMemoryStore({alias: 'me@x', token: 'TK'}), device, log: quietLog});
	const r = await handlers.accountservices.syncDeviceName();
	assert.deepStrictEqual(r, {returnValue: true, deviceName: 'Mandy phone'});
	assert.deepStrictEqual(transport.seen, [], 'nothing went to the server');
});

test('signOut clears the local token', async () => {
	const rig = makeRig({token: {alias: 'me@x', token: 'TK'}, routes: {deauthenticate: () => ({returnValue: true})}});
	await rig.handlers.accountservices.signOut();
	assert.strictEqual(await rig.store.get(), null);
	await assert.rejects(() => rig.handlers.accountservices.getAccountToken(), e => e.errorCode === 'NO_TOKEN');
});

test('signOut revokes locally even when the server call fails', async () => {
	const rig = makeRig({token: {alias: 'me@x', token: 'TK'}, routes: {deauthenticate: () => ({__status: 500})}});
	const r = await rig.handlers.accountservices.signOut();
	assert.strictEqual(r.returnValue, true);
	assert.strictEqual(await rig.store.get(), null);
});

test('updateUsername updates the cache and renames the local account', async () => {
	const rig = makeRig({token: {alias: 'me@x', username: 'old', token: 'TK'}, routes: {updateUsername: (body) => {
		assert.deepStrictEqual(body, {InUpdateUsername: {authToken: 'TK', username: 'fresh'}});
		return {OutUpdateUsername: {username: 'fresh'}};
	}}});
	rig.accounts.state.accounts.push({_id: 'acct-0', templateId: 'com.palm.palmprofile', username: 'old'});
	const r = await rig.handlers.accountservices.updateUsername({username: 'fresh'});
	assert.strictEqual(r.username, 'fresh');
	assert.strictEqual((await rig.store.get()).username, 'fresh');
	assert.strictEqual(rig.accounts.state.accounts[0].username, 'fresh');
});
