#pragma once
#ifdef HMD_TARGET_ESP32
#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <Update.h>
#include <LittleFS.h>
#include <EEPROM.h>
#include <esp_task_wdt.h>
#include <esp_system.h>

#define ESP8266WebServer WebServer

inline String hmdResetReasonStr() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "Power On";
    case ESP_RST_SW:      return "Software Reset";
    case ESP_RST_PANIC:   return "Exception/Panic";
    case ESP_RST_WDT:     return "Watchdog";
    case ESP_RST_DEEPSLEEP: return "Deep Sleep";
    default:              return "ESP32 Reset";
  }
}
#endif
