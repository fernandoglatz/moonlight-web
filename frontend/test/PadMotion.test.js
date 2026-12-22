/*
 * MoonlightWeb — TNR suite. Copyright (C) 2026 Bruno Martin.
 * GPLv3 — see repository LICENSE.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_CALIBRATION,
    MOTION_STORE_KEY,
    PadMotion,
    SWITCH_PRO,
    ULTIMATE2_BT,
    ULTIMATE2_WIRELESS,
    decodeMotion,
    decodeUltimate2,
    isMotionModel,
    linkMotion,
    loadMotionModels,
    parseCalibration,
    saveMotionModels,
    subcommand,
} from '../js/hid/PadMotion.js';

const G = 9.80665;
const KEY = `usb:${SWITCH_PRO}`;

function memoryStorage(initial = {}) {
    const data = { ...initial };
    return {
        getItem: (k) => (k in data ? data[k] : null),
        setItem: (k, v) => void (data[k] = String(v)),
    };
}

/** A 0x30 report's data (no id byte), its three samples given as raw int16. */
function fullReport(samples, length = 63) {
    const view = new DataView(new ArrayBuffer(length));
    samples.forEach((s, i) =>
        s.forEach((v, axis) => view.setInt16(12 + i * 12 + axis * 2, v, true)),
    );
    return view;
}
const same = (s) => fullReport([s, s, s]);

function int16s(values) {
    const view = new DataView(new ArrayBuffer(values.length * 2));
    values.forEach((v, i) => view.setInt16(i * 2, v, true));
    return new Uint8Array(view.buffer);
}
const FACTORY = int16s([0, 0, 0, 16384, 16384, 16384, 10, 20, 30, 13371, 13371, 13371]);

/** A Switch Pro Controller that answers subcommands, over WebHID. */
class FakePad extends EventTarget {
    constructor({ answers = true, outputBytes = 63, openFails = false } = {}) {
        super();
        this.vendorId = 0x057e;
        this.productId = 0x2009;
        this.opened = false;
        this.answers = answers;
        this.sent = [];
        this.spi = { 0x6020: FACTORY, 0x8026: new Uint8Array(20).fill(0xff) };
        this.collections = [
            {
                outputReports: [
                    { reportId: 1, items: [{ reportSize: 8, reportCount: outputBytes }] },
                ],
            },
        ];
        this.open = vi.fn(async () => {
            if (openFails) throw new Error('busy');
            this.opened = true;
        });
        this.close = vi.fn(async () => void (this.opened = false));
    }
    async sendReport(id, data) {
        this.sent.push({ id, data: new Uint8Array(data) });
        if (!this.answers) return;
        const cmd = data[9];
        const reply = new Uint8Array(63);
        reply[12] = 0x80;
        reply[13] = cmd;
        if (cmd === 0x10) {
            reply.set(data.slice(10, 15), 14);
            reply.set(this.spi[data[10] | (data[11] << 8)], 19);
        }
        this.report(0x21, new DataView(reply.buffer));
    }
    report(reportId, data) {
        const e = new window.Event('inputreport');
        Object.assign(e, { reportId, data });
        this.dispatchEvent(e);
    }
}

class FakeHid extends EventTarget {
    constructor(devices = []) {
        super();
        this.devices = devices;
        this.requestDevice = vi.fn(async () => this.devices);
    }
    async getDevices() {
        return this.devices;
    }
}

function setup(pad = new FakePad(), { wanted = true, index = 0, model = SWITCH_PRO } = {}) {
    // Each look at the clock is a Switch Pro report later, unless a test sets it.
    const state = { index, time: 0, step: 15 };
    const hid = new FakeHid(pad ? [pad] : []);
    const send = vi.fn();
    const onModels = vi.fn();
    const motion = new PadMotion({
        hid,
        send,
        onModels,
        indexOf: (key) => (key === `usb:${model}` ? state.index : null),
        now: () => (state.time += state.step),
        storage: memoryStorage(wanted ? { [MOTION_STORE_KEY]: JSON.stringify([model]) } : {}),
        replyMs: 5,
    });
    const ask = (hz = 100) => {
        motion.handleMessage({ type: 'padmotion', index: 0, sensor: 1, hz });
        motion.handleMessage({ type: 'padmotion', index: 0, sensor: 2, hz });
    };
    return { pad, hid, send, onModels, motion, state, ask };
}

describe('Switch Pro motion decoding', () => {
    it('reads a pad lying flat as gravity up, in m/s² on the axes SDL uses', () => {
        const m = decodeMotion(same([0, 0, 4096, 0, 0, 0]), DEFAULT_CALIBRATION);
        expect(m.accel[0]).toBeCloseTo(0, 5);
        expect(m.accel[1]).toBeCloseTo(G, 3);
        expect(m.accel[2]).toBeCloseTo(0, 5);
        expect(m.gyro.every((v) => Math.abs(v) < 1e-6)).toBe(true);
    });

    it('shuffles and signs the axes as SDL does, gyro in deg/s', () => {
        const m = decodeMotion(same([4096, 8192, 0, 1000, 2000, 3000]), DEFAULT_CALIBRATION);
        expect(m.accel[0]).toBeCloseTo(-2 * G, 3);
        expect(m.accel[2]).toBeCloseTo(-G, 3);
        expect(m.gyro[0]).toBeCloseTo(-2000 / 14.2842, 2);
        expect(m.gyro[1]).toBeCloseTo(3000 / 14.2842, 2);
        expect(m.gyro[2]).toBeCloseTo(-1000 / 14.2842, 2);
    });

    it('averages the three samples of a report, so no turn is lost', () => {
        const m = decodeMotion(
            fullReport([
                [0, 0, 4096, 0, 0, 0],
                [0, 0, 4096, 0, 0, 3000],
                [0, 0, 4096, 0, 0, 6000],
            ]),
            DEFAULT_CALIBRATION,
        );
        expect(m.gyro[1]).toBeCloseTo(3000 / 14.2842, 2);
    });

    it('says nothing for a sensor still off or a report too short', () => {
        expect(decodeMotion(same([0, 0, 0, 0, 0, 0]), DEFAULT_CALIBRATION)).toBeNull();
        expect(decodeMotion(new DataView(new ArrayBuffer(20)), DEFAULT_CALIBRATION)).toBeNull();
    });

    it('applies the factory calibration, and the user one over it', () => {
        const factory = parseCalibration(FACTORY, null);
        expect(factory.gyroOffset).toEqual([10, 20, 30]);
        expect(factory.gyroScale[0]).toBeCloseTo(936 / 13361, 6);
        const still = decodeMotion(same([0, 0, 4096, 10, 20, 30]), factory);
        expect(still.gyro.every((v) => Math.abs(v) < 1e-6)).toBe(true);

        const user = new Uint8Array(20);
        user.set([0xb2, 0xa1]);
        user.set(int16s([1, 2, 3, 0, 0, 0, 40, 50, 60]), 2);
        expect(parseCalibration(FACTORY, user).gyroOffset).toEqual([40, 50, 60]);
        // Never written: 0xFF all over.
        expect(parseCalibration(FACTORY, new Uint8Array(20).fill(0xff)).gyroOffset).toEqual([
            10, 20, 30,
        ]);
    });

    it('falls back to the default scales on a missing or absurd calibration', () => {
        expect(parseCalibration(null, null)).toEqual(DEFAULT_CALIBRATION);
        expect(parseCalibration(new Uint8Array(24), null)).toEqual(DEFAULT_CALIBRATION);
        expect(parseCalibration(new Uint8Array(4), null)).toEqual(DEFAULT_CALIBRATION);
    });

    it('builds a subcommand with resting motors, a 4-bit counter and the full size', () => {
        const bytes = subcommand(0x12, 0x40, [1], 48);
        expect(bytes.length).toBe(48);
        expect(Array.from(bytes.slice(0, 11))).toEqual([
            2, 0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40, 0x40, 1,
        ]);
    });
});

/** An Ultimate 2's report data (33 bytes, no id) with one motion sample. */
function ultimate2Report(sample, length = 33) {
    const view = new DataView(new ArrayBuffer(length));
    if (length >= 26) sample.forEach((v, i) => view.setInt16(14 + i * 2, v, true));
    return view;
}

describe('8BitDo Ultimate 2 motion decoding', () => {
    it('reads gravity and turns on SDL axes, full scale 2000 deg/s', () => {
        const m = decodeUltimate2(0x04, ultimate2Report([0, 0, 4096, 32767, 16384, -32767]));
        expect(m.accel[1]).toBeCloseTo(G, 3);
        expect(m.gyro[0]).toBeCloseTo(-1000, 0);
        expect(m.gyro[1]).toBeCloseTo(-2000, 3);
        expect(m.gyro[2]).toBeCloseTo(-2000, 3);
    });

    it('takes its state reports only, and not those of a firmware without motion', () => {
        const sample = [0, 0, 4096, 0, 0, 0];
        for (const id of [0x01, 0x03, 0x04])
            expect(decodeUltimate2(id, ultimate2Report(sample))).not.toBeNull();
        expect(decodeUltimate2(0x05, ultimate2Report(sample))).toBeNull();
        expect(decodeUltimate2(0x03, ultimate2Report(sample, 11))).toBeNull();
    });
});

describe('PadMotion', () => {
    let current = null;
    const make = (...args) => (current = setup(...args));
    beforeEach(() => {
        Object.defineProperty(document, 'visibilityState', {
            value: 'visible',
            configurable: true,
        });
    });
    afterEach(() => {
        current?.motion.stop();
        current = null;
    });

    it('turns the sensor on and tells which pads have motion', async () => {
        const { pad, motion, onModels } = make();
        await motion.start();
        expect(pad.sent.map((s) => s.data[9])).toEqual([0x03, 0x40, 0x10, 0x10]);
        expect(onModels).toHaveBeenLastCalledWith([KEY]);
    });

    it('sends nothing until the host asks, then one message per report', async () => {
        const { pad, motion, send, ask } = make();
        await motion.start();
        pad.report(0x30, same([0, 0, 4096, 10, 20, 30]));
        expect(send).not.toHaveBeenCalled();
        ask();
        pad.report(0x30, same([0, 0, 4096, 10, 20, 30]));
        expect(send).toHaveBeenCalledTimes(1);
        const msg = send.mock.calls[0][0];
        expect(msg).toMatchObject({ type: 'gamepadmotion', index: 0 });
        expect(msg.accel[1]).toBeCloseTo(G, 2);
        expect(msg.gyro.every((v) => v === 0)).toBe(true);
    });

    it('averages a fast pad down to the rate asked, on an Ultimate 2 sent no command', async () => {
        const pad = new FakePad();
        pad.vendorId = 0x2dc8;
        pad.productId = 0x6011;
        const { motion, send, ask, state, onModels } = make(pad, { model: ULTIMATE2_BT });
        state.step = 1;
        await motion.start();
        expect(pad.sent).toEqual([]);
        expect(onModels).toHaveBeenLastCalledWith([`usb:${ULTIMATE2_BT}`]);
        ask(100);
        // A second at 1000 Hz, the turn alternating between 0 and full speed.
        for (let i = 0; i < 1000; i++)
            pad.report(0x04, ultimate2Report([0, 0, 4096, 0, 0, i % 2 ? 32767 : 0]));
        expect(send).toHaveBeenCalledTimes(100);
        const last = send.mock.calls.at(-1)[0];
        expect(last.gyro[1]).toBeCloseTo(1000, 0);
        expect(last.accel[1]).toBeCloseTo(G, 2);
    });

    it('sends only the sensor the host asked for', async () => {
        const { pad, motion, send } = make();
        await motion.start();
        motion.handleMessage({ type: 'padmotion', index: 0, sensor: 2, hz: 100 });
        pad.report(0x30, same([0, 0, 4096, 10, 20, 30]));
        expect(send.mock.calls[0][0].gyro).toBeDefined();
        expect(send.mock.calls[0][0].accel).toBeUndefined();
    });

    it('stops when the host says 0 Hz', async () => {
        const { pad, motion, send, ask } = make();
        await motion.start();
        ask();
        ask(0);
        pad.report(0x30, same([0, 0, 4096, 500, 500, 500]));
        expect(send).not.toHaveBeenCalled();
    });

    it('zeroes the gyro once when the pad is paused, released or the page hidden', async () => {
        const { pad, motion, send, ask, state } = make();
        await motion.start();
        ask();
        const turning = same([0, 0, 4096, 500, 500, 500]);
        pad.report(0x30, turning);
        send.mockClear();
        state.index = null;
        pad.report(0x30, turning);
        pad.report(0x30, turning);
        expect(send.mock.calls).toEqual([[{ type: 'gamepadmotion', index: 0, gyro: [0, 0, 0] }]]);

        state.index = 0;
        pad.report(0x30, turning);
        send.mockClear();
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        pad.report(0x30, turning);
        expect(send.mock.calls).toEqual([[{ type: 'gamepadmotion', index: 0, gyro: [0, 0, 0] }]]);
    });

    it('zeroes the gyro and closes the pad when the stream ends', async () => {
        const { pad, motion, send, ask } = make();
        await motion.start();
        ask();
        pad.report(0x30, same([0, 0, 4096, 500, 500, 500]));
        send.mockClear();
        motion.stop();
        expect(send).toHaveBeenCalledWith({ type: 'gamepadmotion', index: 0, gyro: [0, 0, 0] });
        expect(pad.close).toHaveBeenCalled();
        send.mockClear();
        pad.report(0x30, same([0, 0, 4096, 500, 500, 500]));
        expect(send).not.toHaveBeenCalled();
    });

    it('works on default scales with a pad that never answers', async () => {
        const { pad, motion, send, ask, onModels } = make(new FakePad({ answers: false }));
        await motion.start();
        expect(onModels).toHaveBeenLastCalledWith([KEY]);
        ask();
        pad.report(0x30, same([0, 0, 4096, 0, 0, 0]));
        expect(send.mock.calls[0][0].accel[1]).toBeCloseTo(G, 2);
    });

    it('announces no motion when the pad cannot be opened or is not wanted', async () => {
        const busy = make(new FakePad({ openFails: true }));
        await busy.motion.start();
        expect(busy.onModels).toHaveBeenLastCalledWith([]);
        busy.motion.stop();
        const off = make(new FakePad(), { wanted: false });
        await off.motion.start();
        expect(off.pad.open).not.toHaveBeenCalled();
        expect(off.onModels).toHaveBeenLastCalledWith([]);
    });

    it('follows a pad unplugged and plugged back in', async () => {
        const { pad, hid, motion, onModels } = make();
        await motion.start();
        const gone = new window.Event('disconnect');
        gone.device = pad;
        hid.dispatchEvent(gone);
        expect(onModels).toHaveBeenLastCalledWith([]);
        pad.opened = false;
        const back = new window.Event('connect');
        back.device = pad;
        hid.dispatchEvent(back);
        await vi.waitFor(() => expect(onModels).toHaveBeenLastCalledWith([KEY]));
    });

    it('does not reopen a pad after a stop during its setup', async () => {
        const { pad, motion, onModels } = make();
        const starting = motion.start();
        motion.stop();
        await starting;
        expect(pad.opened).toBe(false);
        expect(onModels).not.toHaveBeenCalledWith([KEY]);
    });

    it('takes only its own messages', () => {
        const { motion } = make();
        expect(motion.handleMessage({ type: 'rumble', index: 0 })).toBe(false);
        expect(motion.handleMessage({ type: 'padmotion', index: 0, sensor: 9, hz: 1 })).toBe(true);
    });
});

describe('the Motion switch', () => {
    it('keeps the models switched on, and survives a broken store', () => {
        const store = memoryStorage();
        saveMotionModels(new Set([SWITCH_PRO]), store);
        expect(Array.from(loadMotionModels(store))).toEqual([SWITCH_PRO]);
        expect(loadMotionModels(memoryStorage({ [MOTION_STORE_KEY]: '{oops' })).size).toBe(0);
    });

    it('switches a model on only when the viewer picked the pad', async () => {
        const store = memoryStorage();
        const hid = new FakeHid([]);
        expect(await linkMotion(hid, SWITCH_PRO, store)).toBe(false);
        expect(loadMotionModels(store).size).toBe(0);
        hid.devices = [new FakePad()];
        expect(await linkMotion(hid, SWITCH_PRO, store)).toBe(true);
        expect(loadMotionModels(store).has(SWITCH_PRO)).toBe(true);
        expect(hid.requestDevice).toHaveBeenLastCalledWith({
            filters: [{ vendorId: 0x057e, productId: 0x2009 }],
        });
        hid.requestDevice.mockRejectedValueOnce(new Error('no gesture'));
        expect(await linkMotion(hid, SWITCH_PRO, memoryStorage())).toBe(false);
    });

    it('knows which pads it can read', () => {
        for (const model of [SWITCH_PRO, ULTIMATE2_BT, ULTIMATE2_WIRELESS])
            expect(isMotionModel(model)).toBe(true);
        expect(isMotionModel('2dc8:301c')).toBe(false); // Ultimate 2C: no sensors
        expect(isMotionModel('045e:028e')).toBe(false);
        expect(isMotionModel(null)).toBe(false);
    });
});

describe('two stream views on one pad, during a quality change', () => {
    it('leaves the pad open for the next view when the previous one stops', async () => {
        const pad = new FakePad();
        const old = setup(pad);
        await old.motion.start();
        const next = setup(pad);
        await next.motion.start();
        next.ask();
        old.motion.stop();
        expect(pad.opened).toBe(true);
        pad.report(0x30, same([0, 0, 4096, 100, 0, 0]));
        expect(next.send).toHaveBeenCalledTimes(1);

        next.motion.stop();
        expect(pad.opened).toBe(false);
        expect(pad.close).toHaveBeenCalledTimes(1);
    });

    it('closes a pad let go of by everyone while it was opening', async () => {
        const pad = new FakePad();
        const { motion } = setup(pad);
        const starting = motion.start();
        await Promise.resolve();
        motion.stop();
        await starting;
        expect(pad.opened).toBe(false);
    });
});
