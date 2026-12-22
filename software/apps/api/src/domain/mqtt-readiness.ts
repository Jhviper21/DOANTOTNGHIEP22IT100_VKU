export interface MqttSubscriptionGrant {
  topic: string;
  qos: number;
}

export function mqttSubscriptionsReady(
  error: Error | null | undefined,
  granted: readonly MqttSubscriptionGrant[] | undefined,
  expectedTopics: readonly string[],
) {
  if (error || !granted || granted.length !== expectedTopics.length) return false;
  const grantsByTopic = new Map(granted.map(({ topic, qos }) => [topic, qos]));
  return expectedTopics.every((topic) => {
    const qos = grantsByTopic.get(topic);
    return qos !== undefined && qos >= 1 && qos <= 2;
  });
}
