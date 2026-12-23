/*
 * MoonlightWeb — browser-based Sunshine/GameStream client.
 * Copyright (C) 2026 Bruno Martin <brunoocto@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option)
 * any later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with
 * this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { t } from '../i18n/i18n.js';
import { escapeHtml } from '../util/escapeHtml.js';

/**
 * Shortcuts of the host's own system, sent from the stream bar: the viewer's
 * system or browser keeps most of them from ever reaching the page. One list
 * for Windows, one for macOS, and one for Linux with what its common desktops
 * share.
 *
 * On Windows, Ctrl+Alt+Del and Win+L are left out: it takes neither from an
 * injected key, so on a Sunshine host they would do nothing.
 *
 * @typedef {{name: string, vk: number, ch?: string}} ShortcutKey
 * @typedef {{id: string, label: string, keys: ShortcutKey[]}} HostShortcut
 */

/** @type {Record<string, ShortcutKey>} */
const K = {
    win: { name: 'Win', vk: 0x5b },
    ctrl: { name: 'Ctrl', vk: 0x11 },
    alt: { name: 'Alt', vk: 0x12 },
    shift: { name: 'Shift', vk: 0x10 },
    tab: { name: 'Tab', vk: 0x09 },
    enter: { name: 'Enter', vk: 0x0d },
    esc: { name: 'Esc', vk: 0x1b },
    f4: { name: 'F4', vk: 0x73 },
    space: { name: 'Space', vk: 0x20 },
    up: { name: '↑', vk: 0x26 },
    // By its place, not its character: macOS reads Cmd+Shift+5 that way too.
    five: { name: '5', vk: 0x35 },
    // The same keys under the names their own keyboards give them.
    cmd: { name: 'Cmd', vk: 0x5b },
    option: { name: 'Option', vk: 0x12 },
    super: { name: 'Super', vk: 0x5b },
};

/** A letter: its US key, and the character a host may find it by. */
const letter = (c) => ({ name: c, vk: c.charCodeAt(0), ch: c.toLowerCase() });

/** @returns {HostShortcut[]} */
function macShortcuts() {
    return [
        { id: 'spotlight', label: t('hostShortcuts.spotlight'), keys: [K.cmd, K.space] },
        { id: 'switchApp', label: t('hostShortcuts.switchApp'), keys: [K.cmd, K.tab] },
        { id: 'missionControl', label: t('hostShortcuts.missionControl'), keys: [K.ctrl, K.up] },
        { id: 'closeWindow', label: t('hostShortcuts.closeWindow'), keys: [K.cmd, letter('W')] },
        { id: 'quitApp', label: t('hostShortcuts.quitApp'), keys: [K.cmd, letter('Q')] },
        { id: 'forceQuit', label: t('hostShortcuts.forceQuit'), keys: [K.cmd, K.option, K.esc] },
        { id: 'screenshot', label: t('hostShortcuts.screenshot'), keys: [K.cmd, K.shift, K.five] },
    ];
}

/** @returns {HostShortcut[]} */
function linuxShortcuts() {
    return [
        { id: 'overview', label: t('hostShortcuts.overview'), keys: [K.super] },
        { id: 'switchWindow', label: t('hostShortcuts.switchWindow'), keys: [K.alt, K.tab] },
        { id: 'showDesktop', label: t('hostShortcuts.showDesktop'), keys: [K.super, letter('D')] },
        { id: 'closeWindow', label: t('hostShortcuts.closeWindow'), keys: [K.alt, K.f4] },
        { id: 'terminal', label: t('hostShortcuts.terminal'), keys: [K.ctrl, K.alt, letter('T')] },
        { id: 'lockScreen', label: t('hostShortcuts.lockScreen'), keys: [K.super, letter('L')] },
    ];
}

/** @returns {HostShortcut[]} */
function windowsShortcuts() {
    return [
        { id: 'startMenu', label: t('hostShortcuts.startMenu'), keys: [K.win] },
        { id: 'switchWindow', label: t('hostShortcuts.switchWindow'), keys: [K.alt, K.tab] },
        { id: 'taskView', label: t('hostShortcuts.taskView'), keys: [K.win, K.tab] },
        { id: 'showDesktop', label: t('hostShortcuts.showDesktop'), keys: [K.win, letter('D')] },
        { id: 'fullscreen', label: t('hostShortcuts.fullscreen'), keys: [K.alt, K.enter] },
        { id: 'closeWindow', label: t('hostShortcuts.closeWindow'), keys: [K.alt, K.f4] },
        {
            id: 'taskManager',
            label: t('hostShortcuts.taskManager'),
            keys: [K.ctrl, K.shift, K.esc],
        },
        { id: 'explorer', label: t('hostShortcuts.explorer'), keys: [K.win, letter('E')] },
        { id: 'gameBar', label: t('hostShortcuts.gameBar'), keys: [K.win, letter('G')] },
        { id: 'settings', label: t('hostShortcuts.settings'), keys: [K.win, letter('I')] },
        { id: 'projection', label: t('hostShortcuts.projection'), keys: [K.win, letter('P')] },
        {
            id: 'screenshot',
            label: t('hostShortcuts.screenshot'),
            keys: [K.win, K.shift, letter('S')],
        },
    ];
}

/**
 * The shortcuts of a host's system. Windows, the common case, for one whose OS
 * is not known.
 * @param {string|null} [hostOs] as the backend reports it (HostOsProbe::toString)
 * @returns {HostShortcut[]}
 */
export function hostShortcuts(hostOs = '') {
    const os = String(hostOs || '').toLowerCase();
    if (os === 'macos') return macShortcuts();
    if (os === 'linux') return linuxShortcuts();
    return windowsShortcuts();
}

/** Keys the Suspend button presses, which the window does not list. */
const UNLISTED = {
    run: [K.win, letter('R')],
    enter: [K.enter],
};

/**
 * Whether the stream bar offers them: to whoever owns the stream. Not on a Wolf
 * host, whose apps run with no desktop around them.
 * @param {{playerMode?: boolean, plainHttp?: boolean,
 *          host?: {backendType?: string}|null}} who
 * @returns {boolean}
 */
export function canSendShortcuts({ playerMode = false, plainHttp = false, host = null } = {}) {
    return !playerMode && !plainHttp && !!host && host.backendType !== 'wolf';
}

/**
 * The input messages of one shortcut: its keys down in order, then up in
 * reverse, the modifiers around the key they apply to.
 * @param {string} id
 * @param {string|null} [hostOs] whose list the id is from
 * @returns {object[]} empty for an id that is not in the list
 */
export function shortcutMessages(id, hostOs = '') {
    const keys = UNLISTED[id] || hostShortcuts(hostOs).find((s) => s.id === id)?.keys || [];
    const has = (k) => keys.some((held) => held.vk === k.vk);
    const mods = {
        ctrlKey: has(K.ctrl),
        shiftKey: has(K.shift),
        altKey: has(K.alt),
        metaKey: has(K.win),
    };
    const message = (type) => (k) => ({
        type,
        keyCode: k.vk,
        code: '',
        key: '',
        ...mods,
        ...(k.ch ? { char: k.ch, chord: true } : {}),
    });
    return [...keys.map(message('keydown')), ...[...keys].reverse().map(message('keyup'))];
}

/**
 * The window's content: one button per shortcut, and Close.
 * @param {string|null} [hostOs]
 */
export function shortcutsHtml(hostOs = '') {
    const rows = hostShortcuts(hostOs)
        .map(({ id, label, keys }) => {
            const kbd = keys
                .map((k) => `<kbd>${escapeHtml(k.name)}</kbd>`)
                .join('<span class="shortcut-plus">+</span>');
            return `<button type="button" class="host-shortcut" data-shortcut="${id}">
                <span class="shortcut-action">${escapeHtml(label)}</span>
                <span class="shortcut-keys">${kbd}</span>
            </button>`;
        })
        .join('');
    return `<div class="share-popin host-shortcuts-popin" role="dialog" aria-modal="true"
                 aria-label="${escapeHtml(t('hostShortcuts.title'))}">
            <h3>${escapeHtml(t('hostShortcuts.title'))}</h3>
            <div class="host-shortcuts-grid">${rows}</div>
            <div class="share-popin-actions">
                <button type="button" class="btn btn-secondary" data-close>${escapeHtml(t('common.close'))}</button>
            </div>
        </div>`;
}
