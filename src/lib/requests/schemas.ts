import { customer, teams } from "../customer.ts";
import { requestModel } from "./model.ts";

/** The request schemas with this customer's teams, for the server. */
export const { requestInputSchema, workRequestSchema } = requestModel({
  teams,
  defaultTeam: customer.defaultTeam,
});
