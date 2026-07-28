import type { AppendStartedEventInput, RunEvent } from "../run-ledger.js";
import type { PostgresRunLedger } from "./postgres-run-ledger.js";

export class PostgresRunEventRepository {
  private readonly ledger: PostgresRunLedger;

  constructor(ledger: PostgresRunLedger) {
    this.ledger = ledger;
  }

  appendStarted(input: AppendStartedEventInput): Promise<RunEvent> {
    return this.ledger.appendStartedEvent(input);
  }

  list(runId: string): Promise<readonly RunEvent[]> {
    return this.ledger.listEvents(runId);
  }
}
