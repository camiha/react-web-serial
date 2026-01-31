const int LED_PIN = 13;

void setup() {
  Serial.begin(9600);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);
}

void loop() {
  if (Serial.available() > 0) {
    digitalWrite(LED_PIN, HIGH);
    while (Serial.available() > 0) {
      Serial.write(Serial.read());
    }
    digitalWrite(LED_PIN, LOW);
  }
}
