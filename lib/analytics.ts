/**
 * No analytics is connected. The screens call these, so a provider can be added
 * here later, once tenants are told what is collected.
 */
export function trackEvent(_eventName: string, _metadata?: Record<string, unknown>) {}
export function setTag(_key: string, _value: string) {}
