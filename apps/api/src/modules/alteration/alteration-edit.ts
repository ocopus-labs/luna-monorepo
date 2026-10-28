import { Prisma } from '@prisma/client';
import {
  alterationInvalid,
  checkDueDate,
  normalizeDescription,
  normalizeMeasurements,
  normalizeWork,
  sealMeasurements,
  sealNotes,
} from 'src/lib/alterations';
import type { Ticket } from './alteration-present';
import type { UpdateAlterationDto } from './dto/alteration.dto';

/**
 * RX-49: the changes an `update` makes to an open ticket (CS-1b moved them
 * out of the service). Each step adds its fields to `data` and its name to
 * `changed` (the audit row's list), in a fixed order; the tailor step, which
 * needs the team, stays in the service between `editDetails` and
 * `editSchedule`.
 */
export interface TicketEdit {
  readonly data: Prisma.AlterationTicketUpdateManyMutationInput;
  readonly changed: string[];
}

export const emptyEdit = (): TicketEdit => ({ data: {}, changed: [] });

function editWork(edit: TicketEdit, row: Ticket, dto: UpdateAlterationDto) {
  if (!dto.work) return row.work;
  const work = normalizeWork(dto.work);
  edit.data.work = work;
  edit.changed.push('work');
  return work;
}

/** New work re-derives the description; a new description is checked against the work. */
function editDescription(
  edit: TicketEdit,
  row: Ticket,
  dto: UpdateAlterationDto,
  work: string[],
) {
  const given = dto.description !== undefined;
  if (!dto.work && !given) return;
  edit.data.description = normalizeDescription(
    work,
    given ? dto.description : row.description,
  );
  if (given) edit.changed.push('description');
}

/** Work, description, measurements and notes (sealed). */
export function editDetails(
  edit: TicketEdit,
  row: Ticket,
  dto: UpdateAlterationDto,
): void {
  editDescription(edit, row, dto, editWork(edit, row, dto));
  if (dto.measurements) {
    edit.data.measurements = sealMeasurements(
      normalizeMeasurements(dto.measurements),
    );
    edit.changed.push('measurements');
  }
  if (dto.notes !== undefined) {
    edit.data.notes = sealNotes(dto.notes);
    edit.changed.push('notes');
  }
}

/** The due date (the stored one may stay even if it has passed). */
function editDueDate(
  edit: TicketEdit,
  row: Ticket,
  dueDate: string,
  today: string,
) {
  const current = row.dueDate.toISOString().slice(0, 10);
  edit.data.dueDate = new Date(
    `${checkDueDate(dueDate, today, { allowPast: dueDate === current })}T00:00:00Z`,
  );
  edit.changed.push('dueDate');
}

function editNotify(edit: TicketEdit, row: Ticket, notify: boolean) {
  if (notify && !row.customerId) {
    throw alterationInvalid(
      'notifyCustomer',
      'This ticket has no customer to tell.',
    );
  }
  edit.data.notifyCustomer = notify;
  edit.changed.push('notifyCustomer');
}

/** Due date, the ready notice and its language. */
export function editSchedule(
  edit: TicketEdit,
  row: Ticket,
  dto: UpdateAlterationDto,
  today: string,
): void {
  if (dto.dueDate !== undefined) editDueDate(edit, row, dto.dueDate, today);
  if (dto.notifyCustomer !== undefined)
    editNotify(edit, row, dto.notifyCustomer);
  if (dto.locale !== undefined) {
    edit.data.locale = dto.locale;
    edit.changed.push('locale');
  }
}
