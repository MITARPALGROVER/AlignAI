import { DecisionPacket } from "../contracts/decisionContract.js";

export interface DecisionEvent {
  eventId: string;
  eventType: "decision-created" | "decision-overridden";
  decisionId: string;
  timestampIso: string;
  actorId: string;
  payload: DecisionPacket;
  previousHash: string;
  eventHash: string;
}

const STORAGE_KEY = "alignai.audit.events";

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `evt_${Math.random().toString(36).slice(2)}`;
}

function simpleHash(input: string): string {
  let hash = 0;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash << 5) - hash + input.charCodeAt(index);
    hash |= 0;
  }
  return `h_${Math.abs(hash).toString(16)}`;
}

function hashEvent(event: Omit<DecisionEvent, "eventHash">): string {
  return simpleHash(JSON.stringify(event));
}

async function readEventsFromChrome(): Promise<DecisionEvent[]> {
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      resolve([]);
      return;
    }
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      const events = (result[STORAGE_KEY] as DecisionEvent[] | undefined) ?? [];
      resolve(events);
    });
  });
}

async function writeEventsToChrome(events: DecisionEvent[]): Promise<void> {
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      resolve();
      return;
    }
    chrome.storage.local.set({ [STORAGE_KEY]: events }, () => resolve());
  });
}

export class AuditLog {
  private memoryEvents: DecisionEvent[] = [];

  async getEvents(): Promise<DecisionEvent[]> {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      return [...this.memoryEvents];
    }
    return readEventsFromChrome();
  }

  async appendEvent(eventType: DecisionEvent["eventType"], actorId: string, packet: DecisionPacket): Promise<DecisionEvent> {
    const events = await this.getEvents();
    const previousHash = events.length === 0 ? "GENESIS" : events[events.length - 1].eventHash;

    const partialEvent: Omit<DecisionEvent, "eventHash"> = {
      eventId: randomId(),
      eventType,
      decisionId: packet.decisionId,
      timestampIso: new Date().toISOString(),
      actorId,
      payload: packet,
      previousHash
    };

    const completeEvent: DecisionEvent = {
      ...partialEvent,
      eventHash: hashEvent(partialEvent)
    };

    const next = [...events, completeEvent];
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      this.memoryEvents = next;
    } else {
      await writeEventsToChrome(next);
    }

    return completeEvent;
  }

  async buildDecisionBundle(decisionId: string): Promise<DecisionEvent[]> {
    const events = await this.getEvents();
    return events.filter((event) => event.decisionId === decisionId);
  }
}
