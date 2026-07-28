import {
  createPatientStateTools,
  patientStateAfterToolCall,
  patientStateBeforeToolCall,
  PATIENT_STATE_POLICY_ID,
} from "../src/index.ts";

export const gelatoPatientStateExtension = {
  name: "gelato-pi-patient-state",
  policyId: PATIENT_STATE_POLICY_ID,
  tools: createPatientStateTools(),
  beforeToolCall: patientStateBeforeToolCall,
  afterToolCall: patientStateAfterToolCall,
};

/** @deprecated Use gelatoPatientStateExtension. */
export const oncoloopPatientStateExtension = gelatoPatientStateExtension;

export default gelatoPatientStateExtension;
