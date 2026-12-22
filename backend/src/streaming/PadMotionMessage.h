/*
 * MoonlightWeb — browser-based Sunshine/GameStream client.
 * Copyright (C) 2026 Bruno Martin <brunoocto@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option)
 * any later version.
 */

#pragma once

#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>

/// A pad's motion sensors between the page and a GameStream host: what the page
/// reads (frontend hid/PadMotion.js), and what the host asks for. One reading
/// of the messages for the three relays. Pure, header-only: tested by
/// tests/test_pad_motion.cpp.
namespace padmotion {

/// The wire's sensor numbers (LI_MOTION_TYPE_*, checked in MoonlightShim.cpp).
constexpr int kAccel = 1;
constexpr int kGyro = 2;

/// How many pads the wire numbers.
constexpr int kMaxPads = 16;

/// Past what any pad's sensors reach (8 g, 2000 deg/s), with room to spare: a
/// value beyond is not a reading.
constexpr double kMaxAccel = 400.0;  // m/s²
constexpr double kMaxGyro = 10000.0; // deg/s

struct Vector
{
    bool present = false;
    float x = 0, y = 0, z = 0;
};

struct Reading
{
    int pad = 0;
    Vector accel; ///< m/s², gravity included
    Vector gyro;  ///< deg/s
};

/// Read a `gamepadmotion` message. False when the pad or a value makes no sense,
/// or when it carries neither sensor; nothing of it is to be used then.
inline bool read(const QJsonObject& msg, Reading* out)
{
    const int pad = msg.value(QStringLiteral("index")).toInt(-1);
    if (pad < 0 || pad >= kMaxPads) return false;
    const auto vector = [&msg](const char* key, double limit, Vector* v) {
        const QJsonValue value = msg.value(QLatin1String(key));
        if (value.isUndefined()) return true;
        const QJsonArray a = value.toArray();
        if (a.size() != 3) return false;
        float axes[3];
        for (int i = 0; i < 3; ++i) {
            if (!a.at(i).isDouble()) return false;
            const double d = a.at(i).toDouble();
            // Written so that NaN fails too.
            if (!(d >= -limit && d <= limit)) return false;
            axes[i] = static_cast<float>(d);
        }
        *v = Vector{true, axes[0], axes[1], axes[2]};
        return true;
    };
    Reading r;
    r.pad = pad;
    if (!vector("accel", kMaxAccel, &r.accel) || !vector("gyro", kMaxGyro, &r.gyro)) return false;
    if (!r.accel.present && !r.gyro.present) return false;
    *out = r;
    return true;
}

/// The host wants @p sensor of @p pad at @p hz, 0 to stop: the page's message.
inline QJsonObject request(int pad, int sensor, int hz)
{
    return QJsonObject{{QStringLiteral("type"), QStringLiteral("padmotion")},
                       {QStringLiteral("index"), pad},
                       {QStringLiteral("sensor"), sensor},
                       {QStringLiteral("hz"), hz}};
}

} // namespace padmotion
