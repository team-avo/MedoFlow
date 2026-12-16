/**
 * The patient terms and conditions, linked from the onboarding form.
 *
 * This replaces F9's clinic-authored terms block (H1), which let each clinic
 * write its own terms into its onboarding template. The terms are the same
 * for every clinic now, so they live on one page instead of in each
 * template's JSON, and the form carries a line pointing here.
 *
 * A server component on purpose. Static prose needs no client JavaScript,
 * and being a server component is what lets it export `metadata` directly:
 * every other page in this route group is `'use client'` and has to put its
 * metadata in a sibling layout (see forms/open/layout.tsx).
 *
 * The copy is deliberately generic and names no jurisdiction. It describes
 * the clinic as the holder of the record and MedoFlow as the software the
 * clinic uses, and it claims no security property the product has not been
 * assessed for. It is boilerplate for a lawyer to replace, not legal advice,
 * and the walkthrough says so as the first owner step.
 */

import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Terms and Conditions',
  description:
    'How your clinic and MedoFlow handle your information, your appointments and your rights.',
}

/** Shown at the top and in section 8, so one edit moves both. */
const LAST_UPDATED = '17 December 2026'

interface Section {
  heading: string
  paragraphs: string[]
  list?: string[]
}

const SECTIONS: Section[] = [
  {
    heading: '1. About these terms',
    paragraphs: [
      'These terms cover your use of the patient features of MedoFlow: booking and managing appointments, filling in forms, reading your visit records, and paying for care. MedoFlow is the software your clinic uses to run its practice. Your care itself, and the clinical record of it, belong to your clinic.',
      'By continuing with a form, a booking or a payment, you are agreeing to these terms. If you do not agree with them, please speak to your clinic rather than continuing.',
      'These terms do not change any rights you have under the law where you live, and they do not replace anything your clinic asks you to sign separately.',
    ],
  },
  {
    heading: '2. Your health information',
    paragraphs: [
      'Your clinic decides what is recorded about you and how long it is kept. MedoFlow stores that information on the clinic’s behalf and does not use it to make decisions about your care.',
      'The information held about you may include:',
    ],
    list: [
      'who you are and how to reach you',
      'your appointments, including ones you cancelled or did not attend',
      'the answers you give on forms, including your health history',
      'notes your clinician writes about a visit, and any prescriptions',
      'payments, invoices and refunds',
      'recordings of a consultation, where you have agreed to them',
    ],
  },
  {
    heading: '3. Who can see your records',
    paragraphs: [
      'Your records are visible to the staff of the clinic you are a patient of, and to nobody at another clinic. If you are a patient of more than one clinic, each one sees only its own record of you.',
      'MedoFlow staff can reach your information only where it is needed to keep the service running or to help your clinic with a problem, and that access is recorded.',
      'Your clinic may share your information with others where it has to: a pharmacy filling a prescription, a laboratory, an insurer, or anyone the law requires. Those disclosures are your clinic’s responsibility and its own privacy notice explains them.',
      'Some parts of the service send information to other companies so they can do a job for your clinic: taking a card payment, sending an email or a text message, hosting a video visit, or turning a consultation recording into a draft note. Each is used only for that job.',
    ],
  },
  {
    heading: '4. Recording of consultations',
    paragraphs: [
      'A consultation is recorded only where you have agreed to it. You are asked once, on your onboarding form, and your answer is kept with that form along with the exact wording you were shown.',
      'If you agree, the recording is used to write a draft of your clinician’s notes. Your clinician reads and approves the notes; the draft is not your record until they do. If you do not agree, your clinician writes the notes themselves and your care is unaffected.',
      'You can change your mind. Tell your clinic and they will update your answer. That applies to consultations from then on, not to notes already written.',
    ],
  },
  {
    heading: '5. Appointments and cancellations',
    paragraphs: [
      'An appointment you book is a request to your clinic, and your clinic confirms it. Some appointments ask for payment before they are confirmed.',
      'Each clinic sets its own cancellation window and any fee for cancelling inside it. The window and the fee that apply to a booking are shown to you before you confirm it and again if you cancel.',
      'If your clinic cancels or moves an appointment, it will tell you, and anything you paid for it is handled under your clinic’s own policy.',
    ],
  },
  {
    heading: '6. Communications',
    paragraphs: [
      'Your clinic may email or text you about your care: a confirmation, a reminder, a form to fill in before a visit, a link to pay, or a prescription being ready. These are part of your care and are not marketing.',
      'If your clinic sends you anything promotional, it must ask you first and must give you a way to stop receiving it. You can ask your clinic to change how it contacts you at any time.',
      'Keep your contact details current with your clinic. A reminder or a form sent to an address you no longer read is still a message your clinic has sent.',
    ],
  },
  {
    heading: '7. Your rights over your information',
    paragraphs: [
      'You can ask your clinic for a copy of what it holds about you, ask it to correct something that is wrong, ask how long it will be kept, or ask it to stop contacting you in a particular way. Ask your clinic, because your clinic holds the record. MedoFlow cannot act on your information without the clinic’s instruction.',
      'Some information cannot simply be deleted on request. A clinical record usually has to be kept for a period set by law or by professional rules, even after you stop being a patient.',
      'You are responsible for keeping your own sign-in details to yourself. If you think someone else has used your account, tell your clinic.',
    ],
  },
  {
    heading: '8. Changes to these terms',
    paragraphs: [
      `These terms were last updated on ${LAST_UPDATED}. They may change as the service changes. The version on this page is the one that applies, and the date above tells you when it was last revised.`,
      'If a change materially affects you, your clinic will tell you rather than relying on you noticing this page.',
    ],
  },
  {
    heading: '9. Contact',
    paragraphs: [
      'For anything about your care, your appointments, your records or your payments, contact your clinic. They hold your record and they are the right people to ask.',
      'For a problem with the software itself, your clinic can raise it with MedoFlow on your behalf.',
    ],
  },
]

export default function PatientTermsAndConditionsPage() {
  return (
    <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-widest text-teal-700">Patients</p>
        <h1 className="mt-3 text-4xl font-black tracking-tight text-slate-900 sm:text-5xl">
          Terms and Conditions
        </h1>
        <p className="mt-4 text-lg text-slate-600">
          How your clinic and MedoFlow handle your information, your appointments and your rights.
        </p>
        <p className="mt-2 text-sm text-slate-500">Last updated {LAST_UPDATED}</p>

        <div className="mt-12 space-y-10">
          {SECTIONS.map((section) => (
            <section key={section.heading}>
              <h2 className="text-xl font-bold tracking-tight text-slate-900">{section.heading}</h2>
              <div className="mt-3 space-y-3">
                {section.paragraphs.map((paragraph) => (
                  <p key={paragraph} className="text-[15px] leading-relaxed text-slate-600">
                    {paragraph}
                  </p>
                ))}
              </div>
              {section.list && (
                <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed text-slate-600">
                  {section.list.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      </div>
    </section>
  )
}
