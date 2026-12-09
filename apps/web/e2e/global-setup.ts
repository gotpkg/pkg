import { startMailSink } from "./support/mail-sink";

/** Starts the suite's mail sink, which both servers under test (`webServer`s) send email to. */
export default async function globalSetup(): Promise<() => Promise<void>> {
    const sink = await startMailSink(Number(process.env.E2E_MAIL_SINK_PORT));
    return () => sink.close();
}
