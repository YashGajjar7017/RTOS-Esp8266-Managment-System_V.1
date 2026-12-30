/**
 * =========================================================================
 *   CYBER-RELAY RTOS // WIRELESS 1KL WATER TANK SLAVE ESP8266 NODE
 * =========================================================================
 * Connects wirelessly to Main ESP8266 (CoreRTOS_Server_AP @ 192.168.4.1)
 * - Reads HC-SR04 / JSN-SR04T Ultrasonic Sensor on D6 (TRIG) & D7 (ECHO)
 * - Pushes 1KL (1000L) tank level to Main ESP (/api/water/slave), which
 *   forwards live telemetry to Cloud (MQTT / Firebase / Vercel)
 * - Receives motor ON/OFF command & tank calibration back from Main ESP
 *   and drives optional local Water Motor Relay on D5 (GPIO14)
 */

#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClient.h>
#include <ArduinoJson.h>

// Wi-Fi Credentials (Main ESP8266 SoftAP by default)
#define MAIN_ESP_SSID     "CoreRTOS_Server_AP"
#define MAIN_ESP_PASS     "XenOS@123"
#define MAIN_ESP_HOST     "http://192.168.4.1"

// Hardware Pins on Slave ESP8266 NodeMCU
#define PIN_TRIG          12  // D6 (GPIO12)
#define PIN_ECHO          13  // D7 (GPIO13)
#define PIN_SLAVE_MOTOR   14  // D5 (GPIO14) - Optional local motor relay at tank
#define RELAY_ACTIVE_LVL  LOW

float g_tankHeightCm = 120.0f;
float g_tankCapacityL = 1000.0f;
float g_fullOffsetCm = 15.0f;
unsigned long g_lastSyncMs = 0;

float measureDistanceCm() {
  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);

  unsigned long dur = pulseIn(PIN_ECHO, HIGH, 25000UL);
  if (dur == 0) return -1.0f;
  float dist = (dur * 0.0343f) * 0.5f;
  if (dist < 2.0f || dist > 400.0f) return -1.0f;
  return dist;
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_TRIG, OUTPUT);
  digitalWrite(PIN_TRIG, LOW);
  pinMode(PIN_ECHO, INPUT);
  pinMode(PIN_SLAVE_MOTOR, OUTPUT);
  digitalWrite(PIN_SLAVE_MOTOR, (RELAY_ACTIVE_LVL == LOW) ? HIGH : LOW);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(MAIN_ESP_SSID, MAIN_ESP_PASS);
  Serial.printf("\n[WATER-SLAVE] Connecting to Main ESP '%s'...\n", MAIN_ESP_SSID);
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    delay(500);
    return;
  }

  unsigned long now = millis();
  if (now - g_lastSyncMs < 3000UL) {
    delay(50);
    return;
  }
  g_lastSyncMs = now;

  float distCm = measureDistanceCm();
  if (distCm < 0.0f) {
    Serial.println(F("[WATER-SLAVE] Ultrasonic echo timeout"));
    return;
  }

  float usable = (g_tankHeightCm > g_fullOffsetCm) ? (g_tankHeightCm - g_fullOffsetCm) : 100.0f;
  float pct = ((g_tankHeightCm - distCm) / usable) * 100.0f;
  if (pct < 0.0f) pct = 0.0f;
  if (pct > 100.0f) pct = 100.0f;
  float liters = (g_tankCapacityL * pct) / 100.0f;

  WiFiClient client;
  HTTPClient http;
  String url = String(MAIN_ESP_HOST) + "/api/water/slave";
  if (http.begin(client, url)) {
    http.addHeader("Content-Type", "application/json");
    StaticJsonDocument<160> req;
    req["distanceCm"] = distCm;
    req["percent"] = pct;
    req["liters"] = liters;
    req["rssi"] = WiFi.RSSI();
    String body;
    serializeJson(req, body);

    int code = http.POST(body);
    if (code == 200) {
      String respStr = http.getString();
      StaticJsonDocument<256> resp;
      if (!deserializeJson(resp, respStr)) {
        bool motorOn = resp["motorOn"] | false;
        g_tankHeightCm = resp["tankHeightCm"] | g_tankHeightCm;
        g_tankCapacityL = resp["capacityLiters"] | g_tankCapacityL;
        digitalWrite(PIN_SLAVE_MOTOR, motorOn ? RELAY_ACTIVE_LVL : ((RELAY_ACTIVE_LVL == LOW) ? HIGH : LOW));
        Serial.printf("[WATER-SLAVE] Synced: %.1fcm (%.1f%% / %.0fL) | Motor=%s\n",
          distCm, pct, liters, motorOn ? "ON" : "OFF");
      }
    } else {
      Serial.printf("[WATER-SLAVE] Main ESP HTTP %d\n", code);
    }
    http.end();
  }
}
