/**
 * Adapter registry: selects the most appropriate adapter for the active page.
 *
 * Selection order (spec section 16):
 *  1. Google Forms adapter when confidently identified.
 *  2. Microsoft Forms adapter when confidently identified.
 *  3. Other registered platform adapters.
 *  4. Generic web form adapter as the fallback.
 *
 * A platform adapter must reach PLATFORM_CONFIDENCE_THRESHOLD or it is
 * skipped: a low-confidence platform detection must never silently take
 * control from the generic engine.
 */
import type { BrowserContext, DetectionResult } from '../shared/types';
import type { AdapterRegistration, FormAdapter } from './adapter-interface';

export const PLATFORM_CONFIDENCE_THRESHOLD = 0.7;
export const PLATFORM_PRIORITY = 100;

export class AdapterRegistry {
  private readonly registrations: AdapterRegistration[] = [];

  register(registration: AdapterRegistration): void {
    this.registrations.push(registration);
  }

  get(id: string): FormAdapter | undefined {
    return this.registrations.find((r) => r.adapter.id === id)?.adapter;
  }

  list(): FormAdapter[] {
    return this.registrations.map((r) => r.adapter);
  }

  /**
   * Run detection across all registered adapters and pick the best one.
   * Returns null when no adapter detects a form at all (generic adapter
   * returning detected=false means the page has no usable form).
   */
  async detectBest(
    context: BrowserContext,
  ): Promise<{ adapter: FormAdapter; detection: DetectionResult } | null> {
    const detections = await Promise.all(
      this.registrations.map(async (registration) => ({
        registration,
        detection: await this.safeDetect(registration.adapter, context),
      })),
    );

    const eligible = detections
      .filter((item) => item.detection.detected)
      .filter((item) => {
        const isPlatformAdapter = item.registration.priority >= PLATFORM_PRIORITY;
        return !isPlatformAdapter || item.detection.confidence >= PLATFORM_CONFIDENCE_THRESHOLD;
      })
      .sort((a, b) => {
        const confidenceDelta = b.detection.confidence - a.detection.confidence;
        if (Math.abs(confidenceDelta) > 0.001) return confidenceDelta;
        return b.registration.priority - a.registration.priority;
      });

    const best = eligible[0];
    return best ? { adapter: best.registration.adapter, detection: best.detection } : null;
  }

  private async safeDetect(adapter: FormAdapter, context: BrowserContext): Promise<DetectionResult> {
    try {
      return await adapter.detect(context);
    } catch (error) {
      return {
        detected: false,
        confidence: 0,
        platform: adapter.id,
        adapterId: adapter.id,
        details: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
