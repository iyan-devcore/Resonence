import { createTRPCRouter } from '../init';
import { billingRouter } from './billing';
import { generationsRouter } from './generations';
import { voicesRouter } from './voices';
import { projectsRouter } from './projects';
import { tasksRouter } from './tasks';
import { employeesRouter } from './employees';
import { jiraRouter } from './jira';
import { monitoringRouter } from './monitoring';
export const appRouter = createTRPCRouter({
  voices: voicesRouter,
  generations: generationsRouter,
  billing: billingRouter,
  projects: projectsRouter,
  tasks: tasksRouter,
  employees: employeesRouter,
  jira: jiraRouter,
  monitoring: monitoringRouter,
});
// export type definition of API
export type AppRouter = typeof appRouter;
