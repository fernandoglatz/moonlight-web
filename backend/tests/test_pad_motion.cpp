/*
 * MoonlightWeb — TNR suite. Copyright (C) 2026 Bruno Martin. GPLv3.
 *
 * A pad's motion sensors on their way to a GameStream host
 * (streaming/PadMotionMessage.h): only whole, sensible readings pass.
 */
#include "test_framework.h"
#include "streaming/PadMotionMessage.h"

#include <QJsonDocument>

namespace {
bool parse(const char* json, padmotion::Reading* out)
{
    return padmotion::read(QJsonDocument::fromJson(QByteArray(json)).object(), out);
}
} // namespace

void run_pad_motion_tests()
{
    SECTION("PadMotion: both sensors, or one of them");
    padmotion::Reading r;
    CHECK(parse(R"({"type":"gamepadmotion","index":2,"accel":[0,9.5,-1],"gyro":[1.5,-2,3]})", &r));
    CHECK_EQ(r.pad, 2);
    CHECK(r.accel.present && r.gyro.present);
    CHECK(r.accel.x == 0.0f && r.accel.y == 9.5f && r.accel.z == -1.0f);
    CHECK(r.gyro.x == 1.5f && r.gyro.y == -2.0f && r.gyro.z == 3.0f);
    CHECK(parse(R"({"index":0,"gyro":[0,0,0]})", &r));
    CHECK(r.gyro.present);
    CHECK(!r.accel.present);

    SECTION("PadMotion: anything else is refused, and changes nothing");
    r = padmotion::Reading{};
    r.pad = 7;
    for (const char* bad :
         {R"({"gyro":[0,0,0]})", R"({"index":-1,"gyro":[0,0,0]})", R"({"index":16,"gyro":[0,0,0]})",
          R"({"index":0})", R"({"index":0,"gyro":[0,0]})", R"({"index":0,"gyro":[0,0,0,0]})",
          R"({"index":0,"gyro":[0,"1",0]})", R"({"index":0,"gyro":[0,null,0]})",
          R"({"index":0,"gyro":5})", R"({"index":0,"gyro":[0,1e30,0]})",
          R"({"index":0,"accel":[0,-401,0]})", R"({"index":0,"accel":[1],"gyro":[0,0,0]})"})
        CHECK(!parse(bad, &r));
    CHECK_EQ(r.pad, 7);

    SECTION("PadMotion: what the host asks, for the page");
    const QJsonObject m = padmotion::request(3, padmotion::kGyro, 100);
    CHECK(m.value("type").toString() == QLatin1String("padmotion"));
    CHECK_EQ(m.value("index").toInt(), 3);
    CHECK_EQ(m.value("sensor").toInt(), 2);
    CHECK_EQ(m.value("hz").toInt(), 100);
}
