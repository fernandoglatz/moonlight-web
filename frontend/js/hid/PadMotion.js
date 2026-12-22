/*
 * MoonlightWeb — browser-based Sunshine/GameStream client.
 * Copyright (C) 2026 Bruno Martin <brunoocto@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option)
 * any later version.
 */

import { deviceKey } from './HidPassthrough.js';

/**
 * Motion controls: the gyroscope and accelerometer of a pad the Gamepad API
 * already forwards, read beside it through WebHID and sent to a GameStream
 * host, which gives them to the DualShock 4 it emulates.
 *
 * The Switch Pro Controller: the browser's own driver sets the pad up and gives
 * its buttons; this file only asks for the full report with the motion samples
 * (0x30), turns the sensor on, and reads the calibration.
 *
 * The 8BitDo Ultimate 2 (its Bluetooth and Wireless versions) in D mode: the
 * motion is in every report, already calibrated. Layout and scales are those of
 * SDL's driver (SDL_hidapi_8bitdo.c); firmware before 1.03 sends none.
 *
 * Units and axes are SDL's, which is what the native Moonlight clients send:
 * m/s² gravity included, deg/s, x to the right, y up, z towards the player.
 *
 * Protocol:
 *   host → page   {type:"padmotion", index, sensor, hz}   sensor 1 accel, 2 gyro; 0 Hz = stop
 *   page → host   {type:"gamepadmotion", index, accel?:[x,y,z], gyro?:[x,y,z]}
 *
 * Reports are averaged into messages at the rate the host asked for: a pad may
 * send a thousand a second. One that sends fewer than asked gives one each.
 *
 * Two pads of the same model cannot be told apart by what the Gamepad API
 * says of them, so the first one read speaks for the model.
 */

export const MOTION_STORE_KEY = 'mw_pad_motion';
export const SWITCH_PRO = '057e:2009';
export const ULTIMATE2_BT = '2dc8:6011';
export const ULTIMATE2_WIRELESS = '2dc8:6012';

const STANDARD_GRAVITY = 9.80665;
const SENSOR_ACCEL = 1;
const SENSOR_GYRO = 2;

const REPORT_SUBCOMMAND = 0x01;
const REPORT_REPLY = 0x21;
const REPORT_FULL = 0x30;
const CMD_REPORT_MODE = 0x03;
const CMD_READ_SPI = 0x10;
const CMD_ENABLE_IMU = 0x40;
const SPI_FACTORY = 0x6020;
const SPI_FACTORY_BYTES = 24;
const SPI_USER = 0x8026;
const SPI_USER_BYTES = 20;

// Offsets in a report's data, which WebHID gives without the id byte.
const IMU_OFFSET = 12;
const IMU_SAMPLES = 3;
const IMU_SAMPLE_BYTES = 12;
const REPLY_COMMAND = 13;
const REPLY_DATA = 14;
const SPI_REPLY_HEADER = 5;

const ULTIMATE2_REPORTS = [0x01, 0x03, 0x04];
const ULTIMATE2_REPORT_BYTES = 33;
const ULTIMATE2_IMU_OFFSET = 14;

const MAX_HZ = 125;
const REPLY_MS = 250;
const TRIES = 3;

export const DEFAULT_CALIBRATION = Object.freeze({
    accelScale: [1 / 4096, 1 / 4096, 1 / 4096], // g per count
    gyroScale: [1 / 14.2842, 1 / 14.2842, 1 / 14.2842], // deg/s per count
    gyroOffset: [0, 0, 0],
});

const ULTIMATE2_CALIBRATION = Object.freeze({
    accelScale: [1 / 4096, 1 / 4096, 1 / 4096],
    gyroScale: [2000 / 32767, 2000 / 32767, 2000 / 32767],
    gyroOffset: [0, 0, 0],
});

const ULTIMATE2 = {
    setup: async () => ULTIMATE2_CALIBRATION,
    decode: decodeUltimate2,
};

/**
 * How each model is read, by `vid:pid`. `setup` gets it going and gives its
 * calibration; `decode` gives the motion in one report, or null.
 */
const MODELS = new Map([
    [
        SWITCH_PRO,
        {
            setup: (pad, device, entry) => pad._setupSwitchPro(device, entry),
            decode: (id, data, cal) => (id === REPORT_FULL ? decodeMotion(data, cal) : null),
        },
    ],
    [ULTIMATE2_BT, ULTIMATE2],
    [ULTIMATE2_WIRELESS, ULTIMATE2],
]);

/** Whether this pad's motion can be read, by `vid:pid`. */
export function isMotionModel(model) {
    return MODELS.has(model);
}

export function loadMotionModels(storage = globalThis.localStorage) {
    try {
        const v = JSON.parse(storage?.getItem(MOTION_STORE_KEY) || '[]');
        return new Set(Array.isArray(v) ? v.filter(isMotionModel) : []);
    } catch {
        return new Set();
    }
}

export function saveMotionModels(models, storage = globalThis.localStorage) {
    try {
        storage?.setItem(MOTION_STORE_KEY, JSON.stringify(Array.from(models)));
    } catch {
        /* private window: the switch does not outlive the page */
    }
}

/**
 * The browser's chooser for one model; switched on when the viewer picked the
 * pad. Needs the click that called it.
 */
export async function linkMotion(hid, model, storage = globalThis.localStorage) {
    if (!hid || !isMotionModel(model)) return false;
    const [vendorId, productId] = model.split(':').map((h) => parseInt(h, 16));
    let chosen = [];
    try {
        chosen = await hid.requestDevice({ filters: [{ vendorId, productId }] });
    } catch {
        chosen = [];
    }
    if (!chosen.length) return false;
    saveMotionModels(loadMotionModels(storage).add(model), storage);
    return true;
}

/** A subcommand's output report: counter, resting motors, command, arguments. */
export function subcommand(counter, command, args, length) {
    const bytes = new Uint8Array(length);
    bytes[0] = counter & 0x0f;
    bytes.set([0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40], 1);
    bytes[9] = command;
    bytes.set(args, 10);
    return bytes;
}

/**
 * The scales and gyro offset from the pad's memory: the factory block, with
 * the user's origins over it when the user calibrated the pad. The defaults
 * when the block is missing or makes no sense (a clone's).
 */
export function parseCalibration(factory, user) {
    if (!factory || factory.length < SPI_FACTORY_BYTES) return DEFAULT_CALIBRATION;
    const triple = (bytes, at) => {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        return [0, 2, 4].map((i) => view.getInt16(at + i, true));
    };
    let accelOrigin = triple(factory, 0);
    const accelCoeff = triple(factory, 6);
    let gyroOffset = triple(factory, 12);
    const gyroCoeff = triple(factory, 18);
    if (user && user.length >= SPI_USER_BYTES && user[0] === 0xb2 && user[1] === 0xa1) {
        accelOrigin = triple(user, 2);
        gyroOffset = triple(user, 14);
    }
    if ([0, 1, 2].some((i) => accelCoeff[i] === accelOrigin[i] || gyroCoeff[i] === gyroOffset[i]))
        return DEFAULT_CALIBRATION;
    return {
        accelScale: accelCoeff.map((c, i) => 4 / (c - accelOrigin[i])),
        gyroScale: gyroCoeff.map((c, i) => 936 / (c - gyroOffset[i])),
        gyroOffset,
    };
}

/**
 * The motion in a full report's data, its three samples averaged: they are 5 ms
 * apart, and a turn integrated from the average is the turn that was made.
 * Null when there is none (too short, or the sensor still off: all zeros).
 * @param {DataView} data
 * @returns {{accel: number[], gyro: number[]}|null}
 */
export function decodeMotion(data, calibration) {
    return decodeSamples(data, IMU_OFFSET, IMU_SAMPLES, calibration);
}

/** The motion in an Ultimate 2's report: one sample, on the Switch Pro's axes. */
export function decodeUltimate2(reportId, data, calibration = ULTIMATE2_CALIBRATION) {
    if (!ULTIMATE2_REPORTS.includes(reportId) || data.byteLength < ULTIMATE2_REPORT_BYTES)
        return null;
    return decodeSamples(data, ULTIMATE2_IMU_OFFSET, 1, calibration);
}

function decodeSamples(data, offset, samples, calibration) {
    if (data.byteLength < offset + samples * IMU_SAMPLE_BYTES) return null;
    const raw = [0, 0, 0, 0, 0, 0];
    let seen = false;
    for (let s = 0; s < samples; s++) {
        for (let i = 0; i < 6; i++) {
            const v = data.getInt16(offset + s * IMU_SAMPLE_BYTES + i * 2, true);
            if (v !== 0) seen = true;
            raw[i] += v / samples;
        }
    }
    if (!seen) return null;
    const { accelScale, gyroScale, gyroOffset } = calibration;
    const a = [0, 1, 2].map((i) => raw[i] * accelScale[i] * STANDARD_GRAVITY);
    const g = [0, 1, 2].map((i) => (raw[3 + i] - gyroOffset[i]) * gyroScale[i]);
    return { accel: [-a[1], a[2], -a[0]], gyro: [-g[1], g[2], -g[0]] };
}

/** Three decimals are past the sensor's noise, and keep the message short. */
const rounded = (v) => v.map((n) => Math.round(n * 1000) / 1000 || 0);

/** The size of the subcommand report on this link: 63 over USB, 48 over Bluetooth. */
function subcommandBytes(device) {
    for (const c of device.collections || [])
        for (const r of c.outputReports || [])
            if (r.reportId === REPORT_SUBCOMMAND) {
                const bits = (r.items || []).reduce((n, i) => n + i.reportSize * i.reportCount, 0);
                if (bits >= 16 * 8) return Math.ceil(bits / 8);
            }
    return 63;
}

/**
 * How many readers each device has. A quality change starts the next stream
 * view before the previous one stops, and both are given the same HIDDevice:
 * only the last one out closes it.
 */
const readers = new WeakMap();

function hold(device) {
    readers.set(device, (readers.get(device) || 0) + 1);
}

function letGo(device) {
    readers.set(device, Math.max(0, (readers.get(device) || 0) - 1));
    closeUnread(device);
}

function closeUnread(device) {
    if (!readers.get(device) && device.opened) device.close().catch(() => {});
}

export class PadMotion {
    /**
     * @param {object} o
     * @param {HID} [o.hid] navigator.hid
     * @param {(msg: object) => void} o.send JSON on the input channel
     * @param {(key: string) => number|null} o.indexOf the controller number of a
     *     forwarded pad (`usb:vid:pid`), null while it is not to be heard
     * @param {(keys: string[]) => void} [o.onModels] the pads that have motion now
     * @param {Storage} [o.storage]
     * @param {() => number} [o.now]
     * @param {number} [o.replyMs] how long a subcommand's answer is waited for
     */
    constructor({
        hid = globalThis.navigator?.hid,
        send,
        indexOf,
        onModels = null,
        storage = globalThis.localStorage,
        replyMs = REPLY_MS,
        now = () => performance.now(),
    }) {
        this._hid = hid || null;
        this._send = send;
        this._indexOf = indexOf;
        this._onModels = onModels;
        this._storage = storage;
        this._replyMs = replyMs;
        this._now = now;
        this._stopped = false;
        this._rates = new Map(); // controller number -> { [sensor]: hz }
        this._devices = new Map(); // HIDDevice -> its entry (_attach)
        this._onConnect = (e) => this._attach(e.device).then(() => this._tell());
        this._onDisconnect = (e) => {
            // Its pad leaves the host with it: no gyro to zero.
            if (this._detach(e.device)) this._tell();
        };
    }

    /** Open the pads switched on that the browser already lets this page read. */
    async start() {
        if (!this._hid) return;
        this._hid.addEventListener('connect', this._onConnect);
        this._hid.addEventListener('disconnect', this._onDisconnect);
        let devices = [];
        try {
            devices = await this._hid.getDevices();
        } catch {
            devices = [];
        }
        await Promise.all(devices.map((d) => this._attach(d)));
        this._tell();
    }

    stop() {
        if (this._stopped) return;
        this._stopped = true;
        this._hid?.removeEventListener('connect', this._onConnect);
        this._hid?.removeEventListener('disconnect', this._onDisconnect);
        for (const [device, entry] of Array.from(this._devices)) {
            this._rest(entry);
            this._detach(device);
        }
    }

    /** A message from the host; true when it was ours. */
    handleMessage(msg) {
        if (!msg || msg.type !== 'padmotion') return false;
        if (msg.sensor === SENSOR_ACCEL || msg.sensor === SENSOR_GYRO) {
            const rates = this._rates.get(msg.index) || {};
            rates[msg.sensor] = Number(msg.hz) || 0;
            this._rates.set(msg.index, rates);
        }
        return true;
    }

    _tell() {
        if (this._stopped || !this._onModels) return;
        const ready = Array.from(this._devices.values()).filter((e) => e.ready);
        this._onModels(Array.from(new Set(ready.map((e) => e.key))));
    }

    async _attach(device) {
        const model = deviceKey(device);
        if (this._stopped || this._devices.has(device)) return;
        if (!isMotionModel(model) || !loadMotionModels(this._storage).has(model)) return;
        const entry = {
            key: `usb:${model}`,
            decode: MODELS.get(model).decode,
            calibration: DEFAULT_CALIBRATION,
            ready: false,
            counter: 0,
            waiting: null, // { matches, resolve } for the reply expected
            turning: null, // controller number last sent a gyro
            sum: [0, 0, 0, 0, 0, 0], // accel and gyro since the last message
            count: 0,
            sentAt: -Infinity,
            listener: null,
        };
        this._devices.set(device, entry);
        hold(device);
        try {
            if (!device.opened) await device.open();
        } catch {
            if (this._devices.get(device) === entry) this._detach(device);
            return;
        }
        if (this._devices.get(device) !== entry) {
            // Let go of while it was opening.
            closeUnread(device);
            return;
        }
        entry.listener = (e) => this._onReport(entry, e.reportId, e.data);
        device.addEventListener('inputreport', entry.listener);
        entry.calibration = await MODELS.get(model).setup(this, device, entry);
        entry.ready = true;
    }

    /**
     * A pad that answers nothing may still send motion, since the browser's own
     * driver turns the sensor on as well: the default scales then.
     */
    async _setupSwitchPro(device, entry) {
        await this._command(device, entry, CMD_REPORT_MODE, [REPORT_FULL]);
        await this._command(device, entry, CMD_ENABLE_IMU, [1]);
        const factory = await this._readSpi(device, entry, SPI_FACTORY, SPI_FACTORY_BYTES);
        const user = factory && (await this._readSpi(device, entry, SPI_USER, SPI_USER_BYTES));
        return parseCalibration(factory, user);
    }

    /** Stop reading a device; false when it was not read. */
    _detach(device) {
        const entry = this._devices.get(device);
        if (!entry) return false;
        this._devices.delete(device);
        if (entry.listener) device.removeEventListener('inputreport', entry.listener);
        if (entry.waiting) entry.waiting.resolve(null);
        letGo(device);
        return true;
    }

    async _readSpi(device, entry, address, length) {
        const args = [address & 0xff, address >> 8, 0, 0, length];
        // The browser's driver reads this memory too: only the answer about
        // this address is ours.
        const reply = await this._command(device, entry, CMD_READ_SPI, args, (d) =>
            args.every((b, i) => d[i] === b),
        );
        const bytes = reply && reply.slice(SPI_REPLY_HEADER, SPI_REPLY_HEADER + length);
        return bytes && bytes.length === length ? bytes : null;
    }

    /** Send a subcommand until it is answered; its reply's data, or null. */
    async _command(device, entry, command, args, accept = () => true) {
        for (let i = 0; i < TRIES; i++) {
            if (this._devices.get(device) !== entry) return null;
            let timer = null;
            /** @type {Promise<Uint8Array|null>} */
            const reply = new Promise((resolve) => {
                entry.waiting = {
                    matches: (cmd, data) => cmd === command && accept(data),
                    resolve,
                };
                timer = setTimeout(() => resolve(null), this._replyMs);
            });
            const bytes = subcommand(entry.counter++, command, args, subcommandBytes(device));
            try {
                await device.sendReport(REPORT_SUBCOMMAND, bytes);
            } catch {
                /* unplugged, or refused: the wait below runs out */
            }
            const data = await reply;
            clearTimeout(timer);
            entry.waiting = null;
            if (data) return data;
        }
        return null;
    }

    _onReport(entry, reportId, data) {
        if (reportId === REPORT_REPLY) {
            if (!entry.waiting || data.byteLength <= REPLY_DATA) return;
            const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            const body = bytes.slice(REPLY_DATA);
            if (entry.waiting.matches(bytes[REPLY_COMMAND], body)) entry.waiting.resolve(body);
            return;
        }
        if (!entry.ready) return;

        const index = document.visibilityState === 'hidden' ? null : this._indexOf(entry.key);
        // Paused, released or renumbered: the host would keep on turning at the
        // last speed it heard.
        if (entry.turning !== null && entry.turning !== index) this._rest(entry);
        const rates = index === null ? null : this._rates.get(index);
        const hz = rates ? Math.max(rates[SENSOR_ACCEL] || 0, rates[SENSOR_GYRO] || 0) : 0;
        if (hz <= 0) {
            this._forget(entry);
            return;
        }
        const motion = entry.decode(reportId, data, entry.calibration);
        if (!motion) return;
        [...motion.accel, ...motion.gyro].forEach((v, i) => (entry.sum[i] += v));
        entry.count++;
        const now = this._now();
        if (now - entry.sentAt < 1000 / Math.min(hz, MAX_HZ)) return;
        entry.sentAt = now;
        const mean = rounded(entry.sum.map((v) => v / entry.count));
        this._forget(entry);
        const msg = { type: 'gamepadmotion', index };
        if (rates[SENSOR_ACCEL] > 0) msg.accel = mean.slice(0, 3);
        if (rates[SENSOR_GYRO] > 0) {
            msg.gyro = mean.slice(3);
            entry.turning = index;
        }
        this._send(msg);
    }

    /** Drop what was averaged so far. */
    _forget(entry) {
        entry.sum.fill(0);
        entry.count = 0;
    }

    /** The gyro back to zero on the host, once. */
    _rest(entry) {
        this._forget(entry);
        if (entry.turning === null) return;
        this._send({ type: 'gamepadmotion', index: entry.turning, gyro: [0, 0, 0] });
        entry.turning = null;
    }
}
