// Copyright (c) 2026 Herman van Hazendonk <github.com@herrie.org>
// SPDX-License-Identifier: GPL-3.0-or-later

'use strict';

/*
	device.js: this device's profile, and its mapping into the shapes the
	account backend expects (getDeviceParams / getROMTokens, from the community
	palm_profile_util.js). The server upserts by nduId, so the nduId is the one
	field that must be right; the rest default to "" where LuneOS has no
	equivalent of a 2011 Palm ROM token.

	The nduId here is the account device id (deviceid.js), never the
	platform's, and "" where the device has none; the hardware serial number is
	never sent: either would identify the hardware to the server.

	What a person needs to tell their devices apart in the account's device
	list is sent as LuneOS itself words it:
	- deviceModel: the com.palm.properties.deviceName system property
	  ("Google Pixel 6a"), which luneos-device-config writes for each device;
	- firmwareVersion: the OS name and release from systemservice's osInfo
	  ("LuneOS 1.0 (Rockhopper 1.0-wrynose-unofficial)");
	- deviceName: the name the user gave the device, else the short model name
	  (com.palm.properties.deviceNameShort, "Pixel 6a").
	Each falls back to what deviceInfo/query says, and none is fatal: every
	call made for the profile gets PROFILE_TIMEOUT_MS and no longer. A sign-in
	waits for the profile, and luna-prefs drops a request without answering it
	when the hub does not answer its access check, so a call left to wait for
	ever (palmcall.js's default) would take the sign-in with it.

	nduId is the id itself or a function giving it.
*/

const SYSTEM = 'luna://com.palm.systemservice';
const PREFERENCES = 'luna://com.palm.preferences';
const OS_KEYS = ['webos_name', 'webos_release', 'core_os_name', 'core_os_release'];
const PROFILE_TIMEOUT_MS = 3000;

function text(v) {
	return typeof v === 'string' ? v.trim() : '';
}

function createDevice({pc, nduId, log = console, timeoutMs = PROFILE_TIMEOUT_MS} = {}) {
	const idOf = typeof nduId === 'function' ? nduId : () => nduId;
	const within = {timeoutMs};

	// A com.palm.properties.* value, or "" where there is none.
	async function systemProperty(key) {
		try {
			const r = await pc.call(PREFERENCES, 'systemProperties/Get', {key}, within);
			return text(r && r[key]);
		} catch (e) {
			return '';
		}
	}

	// "LuneOS 1.0 (Rockhopper 1.0-wrynose-unofficial)", or "" where osInfo has nothing.
	async function osVersion() {
		try {
			const r = await pc.call(SYSTEM, 'osInfo/query', {parameters: OS_KEYS}, within);
			const name = [text(r.webos_name), text(r.webos_release)].filter(Boolean).join(' ');
			const core = [text(r.core_os_name), text(r.core_os_release)].filter(Boolean).join(' ');
			return name && core ? name + ' (' + core + ')' : (name || core);
		} catch (e) {
			return '';
		}
	}

	// The device profile the bus returns: { returnValue, deviceInfo }.
	async function getDeviceProfile() {
		const id = idOf();
		let info = {nduId: id};
		try {
			const r = await pc.call('palm://com.palm.systemservice', 'deviceInfo/query', {}, within);
			info.deviceName = r.device_name || r.deviceName || '';
			info.deviceModel = r.modelName || r.device_name || '';
			info.firmwareVersion = r.platformVersion || r.firmware_version || '';
			info.platform = 'luneos';
		} catch (e) {
			log.warn && log.warn('device: deviceInfo/query failed: ' + (e && e.message || e));
		}
		const [model, shortModel, os] = await Promise.all([
			systemProperty('com.palm.properties.deviceName'),
			systemProperty('com.palm.properties.deviceNameShort'),
			osVersion()
		]);
		if (model) {
			info.deviceModel = model;
		}
		if (os) {
			info.firmwareVersion = os;
		}
		// The board name deviceInfo gives ("bluejay") is no name for a person:
		// the user's own name comes first, then the short model name.
		if (shortModel) {
			info.deviceName = shortModel;
		}
		try {
			const p = await pc.call(SYSTEM, 'getPreferences', {keys: ['deviceName']}, within);
			if (p && text(p.deviceName)) {
				info.deviceName = text(p.deviceName);
			}
		} catch (e) { /* a missing name is not fatal */ }
		if (!info.deviceName) {
			info.deviceName = 'LuneOS device';
		}
		info.nduId = id;
		return {returnValue: true, deviceInfo: info};
	}

	// The "device" block of an authenticate request.
	function getDeviceParams(info) {
		info = info || {};
		const id = info.nduId || idOf() || '';
		return {
			serialNumber: '',
			HPSerialNumber: '',
			carrier: info.carrier || '',
			dataNetwork: info.dataNetwork || '',
			deviceID: id,
			phoneNumber: info.phoneNumber || '',
			nduID: id,
			deviceModel: info.deviceModel || '',
			firmwareVersion: info.firmwareVersion || '',
			network: info.network || '',
			platform: info.platform || 'luneos',
			macAddress: '',
			homeMcc: info.homeMcc || '',
			homeMnc: info.homeMnc || '',
			currentMcc: info.currentMcc || '',
			currentMnc: info.currentMnc || '',
			productSku: info.productSku || ''
		};
	}

	// The "romToken" block. LuneOS has none of HP's signed ROM tokens; the
	// community backend accepts the call without them, so these are "".
	function getROMTokens(info) {
		info = info || {};
		return {
			buildVariant: info.dmSets || '',
			serverAuthType: info.serverAuthType || '',
			serverPwd: info.serverPwd || '',
			serverNonce: info.serverNonce || '',
			clientCredential: info.clientCredential || '',
			clientPwd: info.clientPwd || '',
			clientNonce: info.clientNonce || '',
			softwareBuildBranch: info.softwareBuildBranch || '',
			swUpdateTarget: info.swUpdateTarget || '',
			softwareBuildNumber: info.softwareVersion || info.firmwareVersion || ''
		};
	}

	return {getDeviceProfile, getDeviceParams, getROMTokens};
}

module.exports = {createDevice, PROFILE_TIMEOUT_MS};
