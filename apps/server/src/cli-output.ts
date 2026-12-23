/**
 * Terminal output of the command line parts (`secrets`, `backup`, `restore`, startup errors).
 * They run before the server logger exists and talk to a person, not to a log collector, so they
 * write plain lines to stdout/stderr. This is the only place besides the logger that prints
 * (ESLint `no-console` is on for the server sources).
 */
export const cliOut = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

export const cliErr = (line: string): void => {
  process.stderr.write(`${line}\n`);
};
