// Initial ESP32-S3 bring-up: verify upload and USB Serial before wiring sensors.

void setup() {
  Serial.begin(115200);
  delay(1200);

  Serial.println();
  Serial.println("Fall Detection project: ESP32-S3 is running.");
  Serial.printf("Chip: %s\n", ESP.getChipModel());
  Serial.printf("Cores: %u\n", ESP.getChipCores());
}

void loop() {
  Serial.printf("Uptime: %lu ms | Free heap: %u bytes\n",
                static_cast<unsigned long>(millis()), ESP.getFreeHeap());
  delay(1000);
}
