/*
 * MoonlightWeb — TNR suite. Copyright (C) 2026 Bruno Martin.
 * GPLv3 — see repository LICENSE.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StreamView } from '../js/ui/StreamView.js';
import { gestureRows, keyboardShortcutRows } from '../js/util/shortcutsHelp.js';

/**
 * The help button of the stream bar: MoonlightWeb's own shortcuts, the list the
 * startup slide shows for a few seconds. Nothing in it is sent to the host.
 * jsdom has touch events, so this page counts as a touch device.
 */

const P = StreamView.prototype;

function view(overrides = {}) {
    const root = document.createElement('div');
    root.innerHTML = '<div class="stream-header"><button id="btn-stream-quit">Stop</button></div>';
    document.body.appendChild(root);
    return {
        _rootEl: root,
        _playerMode: false,
        _plainHttp: false,
        _mouseAllowed: true,
        host: { backendType: '', hostOs: 'windows' },
        connected: true,
        webrtc: { send: vi.fn() },
        _refocusCapture: vi.fn(),
        _touchPadAvailable: () => false,
        _shortcutsHelpOpts: P._shortcutsHelpOpts,
        _mountHelpButton: P._mountHelpButton,
        _mountShortcutsButton: P._mountShortcutsButton,
        _mountSuspendButton: P._mountSuspendButton,
        _openHelp: P._openHelp,
        _openShortcuts: P._openShortcuts,
        _addCompactActions: P._addCompactActions,
        ...overrides,
    };
}

const button = () => document.querySelector('#btn-stream-help');
const overlays = () => document.querySelectorAll('.stream-help-overlay');

beforeEach(() => {
    document.body.innerHTML = '';
});

describe('the help button', () => {
    it('sits between Shortcuts and Suspend, once', () => {
        const v = view();
        v._mountSuspendButton();
        v._mountShortcutsButton();
        v._mountHelpButton();
        v._mountHelpButton();
        const ids = [...document.querySelectorAll('.stream-header button')].map((b) => b.id);
        expect(ids).toEqual([
            'btn-stream-shortcuts',
            'btn-stream-help',
            'btn-stream-suspend',
            'btn-stream-quit',
        ]);
    });

    it('is there on a host with no Shortcuts button, and for a guest', () => {
        view({ host: { backendType: 'wolf', hostOs: 'linux' } })._mountHelpButton();
        expect(button()).not.toBeNull();
        document.body.innerHTML = '';
        view({ _playerMode: true })._mountHelpButton();
        expect(button()).not.toBeNull();
    });

    it('comes to a touch guest only with the mouse, once there is a picture', () => {
        const guest = (seen) =>
            view({
                _playerMode: true,
                _mouseAllowed: false,
                _firstFrameRendered: seen,
                _syncNativeZoomButton: vi.fn(),
                _lockRefusalKnown: vi.fn(),
                _setMouseAllowed: P._setMouseAllowed,
            });
        const early = guest(false);
        early._setMouseAllowed(true);
        expect(button()).toBeNull();
        const v = guest(true);
        v._mountHelpButton();
        expect(button()).toBeNull();
        v._setMouseAllowed(true);
        expect(button()).not.toBeNull();
    });

    it('does nothing without a bar', () => {
        expect(() => view({ _rootEl: null })._mountHelpButton()).not.toThrow();
        view({ _rootEl: document.createElement('div') })._mountHelpButton();
        expect(button()).toBeNull();
    });
});

describe('its window', () => {
    const actions = () =>
        [...document.querySelectorAll('.stream-help-overlay .shortcut-action')].map(
            (a) => a.textContent,
        );

    it('lists the gestures on a touch device', () => {
        view()._openHelp();
        expect(actions()).toEqual(gestureRows(false).map(([action]) => action));
    });

    it('lists every key combo on a computer, once open, and takes the keyboard', () => {
        const v = view({ _shortcutsHelpOpts: () => ({ touch: false, isMac: false }) });
        v._mountHelpButton();
        button().click();
        v._openHelp();
        expect(overlays()).toHaveLength(1);
        expect(actions()).toEqual(keyboardShortcutRows(false).map(([action]) => action));
        expect(StreamView.isLocalKeyboardTarget(document.activeElement)).toBe(true);
    });

    it('closes on Escape, the backdrop and Close, sending nothing', () => {
        const v = view();
        const ways = [
            () =>
                document.dispatchEvent(
                    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
                ),
            () => overlays()[0].click(),
            () => document.querySelector('.stream-help-overlay [data-close]').click(),
        ];
        for (const close of ways) {
            v._openHelp();
            document.querySelector('.shortcut-row').click();
            expect(overlays()).toHaveLength(1);
            close();
            expect(overlays()).toHaveLength(0);
        }
        expect(v._refocusCapture).toHaveBeenCalledTimes(3);
        expect(v.webrtc.send).not.toHaveBeenCalled();
    });

    it('opens from the Shortcuts window on a compact bar', () => {
        vi.useFakeTimers();
        const v = view();
        v._mountShortcutsButton();
        v._mountHelpButton();
        document.querySelector('.stream-header').classList.add('is-compact');
        v._openShortcuts();
        document.querySelector('[data-bar="btn-stream-help"]').click();
        vi.runAllTimers();
        expect(document.querySelector('.host-shortcuts-overlay')).toBeNull();
        expect(overlays()).toHaveLength(1);
        vi.useRealTimers();
    });
});
