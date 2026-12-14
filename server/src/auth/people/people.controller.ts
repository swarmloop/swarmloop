import { Body, Controller, ForbiddenException, Get, Param, Put } from '@nestjs/common';
import type { PeopleView, PersonView, SetRoleBody } from '../../contract/people/people';
import { input } from '../../core/input/pipe';
import { Actor } from '../guard/actor.decorator';
import { setRoleBody, nameParam } from '../route-inputs';
import { PeopleService } from './people.service';

/** The people of the server, for admins. */
@Controller('people')
export class PeopleController {
  constructor(private readonly people: PeopleService) {}

  @Get()
  async list(@Actor() actor: string | null): Promise<PeopleView> {
    if (!actor || !(await this.people.isAdmin(actor))) {
      throw new ForbiddenException('only an admin can list people');
    }
    return { people: await this.people.list() };
  }

  @Put(':login/role')
  setRole(
    @Actor() actor: string | null,
    @Param('login', input(nameParam)) login: string,
    @Body(input(setRoleBody)) body: SetRoleBody,
  ): Promise<PersonView> {
    return this.people.setRole(actor ?? '', login, body.role);
  }
}
