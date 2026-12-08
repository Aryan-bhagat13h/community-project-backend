import nodemailer from 'nodemailer'
import { ApiError } from '../utils/api-error.js'

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.gmail.com",
  port: Number(process.env.SMTP_PORT) || 587,
  secure: false, 
  auth: {
    user: process.env.EMAIL,
    pass: process.env.PASSWORD,
  },
})

const sendMail = async ({ to, from, subject, html }) => {
  if (!to || !subject || !html) {
    throw new ApiError(400, "To, subject, and html fields are required")
  }

  const sender = from || `Civic Management System <${process.env.EMAIL}>`

  const info = await transporter.sendMail({
    from: sender,
    to,
    subject,
    html
  })

  if (!info) {
    throw new ApiError(500, "Failed to send email")
  }

  return info
}

const sendOtpMail = async (to, otp) => {
  return sendMail({
    to,
    subject: "Your password reset OTP",
    html: `
      <div style="font-family: sans-serif; max-width:480px; margin: auto;">
        <h2>Password Reset Request</h2>
        <p>Use the OTP below to reset your password. This code is valid for 10 minutes.</p>
        <p style="font-size: 28px; font-weight: bold; letter-spacing: 4px;">${otp}</p>
        <p style="color: #666; font-size: 13px;">
          If you didn't request this, you can safely ignore this email.
        </p>
      </div>`
  })
}

const sendWelcomeMail = async (to, user) => {
  return sendMail({
    to,
    subject: "Welcome to Problems Repository & Innovation Exchange Platform",
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin: auto;">
        <h2>Welcome Aboard!</h2>
        <p>Welcome to Problems Repository & Innovation Exchange Platform, ${user.name}!</p>
        <p style="color: #666; font-size: 13px;">
          Our mission is to connect problem solvers with real-world challenges and foster innovative solutions.
        </p>
        <p>Check out our website to find and register problems.</p>
      </div>`
  })
}
const sendRegisterProblem = async (to, problem) => {
  return sendMail({
    to,
    subject: `Your problem "${problem.title}" has been registered successfully`,
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin: auto;">
        <h2>Problem Registered</h2>
        <p>Your problem has been registered successfully</p>
        <p><strong>${problem.title}</strong></p>
        <p style="color: #666; font-size: 13px;">
          Problem ID: ${problem._id}
        </p>
        <p>Check out our website to track the problem</p>
      </div>`
  })
}

const sendProblemResolved = async (to, problem) => {
  return sendMail({
    to,
    subject: `Your reported issue "${problem.title}" has been resolved`,
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin: auto;">
        <h2>Issue Resolved</h2>
        <p>Good news — the issue you reported has been marked as resolved:</p>
        <p><strong>${problem.title}</strong></p>
        <p style="color: #666; font-size: 13px;">
          Issue ID: ${problem._id}
        </p>
        <p>If you believe this issue isn't actually fixed, you can reopen it from your dashboard.</p>
      </div>`
  })
}

const sendEventMail = async (to, subject, heading, bodyHtml) => {
  return sendMail({
    to,
    subject,
    html: `
      <div style="font-family: sans-serif; max-width: 520px; margin: auto; border: 1px solid #eee; padding: 20px; border-radius: 8px;">
        <h2 style="margin-top: 0;">${heading}</h2>
        ${bodyHtml}
        <p style="color: #666; font-size: 12px; margin-top: 24px;">
          Civic &amp; Community Project Management Platform
        </p>
      </div>`,
  })
}

const sendMentorshipRequestMail = async (to, { facultyName, teamName }) => {
  return sendEventMail(
    to,
    `New Mentorship Request from ${teamName}`,
    "New Mentorship Request",
    `<p>Hello ${facultyName || "Faculty"},</p>
     <p>Team <strong>${teamName}</strong> has requested you to mentor their project.</p>
     <p>Log in to your faculty dashboard to review and respond to this request.</p>`
  )
}

const sendMentorshipDecisionMail = async (to, { teamName, facultyName, accepted }) => {
  const statusLabel = accepted ? "Accepted" : "Declined"
  return sendEventMail(
    to,
    `Mentorship Request ${statusLabel} by ${facultyName}`,
    `Mentorship Request ${statusLabel}`,
    `<p>Hello Team <strong>${teamName}</strong>,</p>
     <p><strong>${facultyName}</strong> has <strong>${statusLabel.toLowerCase()}</strong> your mentorship request.</p>`
  )
}

const sendProposalStatusMail = async (to, { proposalTitle, status, feedback }) => {
  const label = String(status || "").replace(/_/g, " ")
  return sendEventMail(
    to,
    `Proposal Update: "${proposalTitle}" is ${label}`,
    "Project Proposal Update",
    `<p>Your proposal <strong>${proposalTitle}</strong> has been updated to: <strong>${label}</strong>.</p>
     ${feedback ? `<p><strong>Feedback:</strong> ${feedback}</p>` : ""}`
  )
}

const sendReportStatusMail = async (to, { reportType, reportTitle, status, feedback, grade }) => {
  const label = String(status || "").replace(/_/g, " ")
  return sendEventMail(
    to,
    `${reportType} Update: "${reportTitle}" is ${label}`,
    `${reportType} Update`,
    `<p><strong>${reportTitle}</strong> status is now: <strong>${label}</strong>.</p>
     ${grade ? `<p><strong>Grade:</strong> ${grade}</p>` : ""}
     ${feedback ? `<p><strong>Feedback:</strong> ${feedback}</p>` : ""}`
  )
}

export {
  sendProblemResolved,
  sendOtpMail,
  sendMail,
  sendRegisterProblem,
  sendWelcomeMail,
  sendEventMail,
  sendMentorshipRequestMail,
  sendMentorshipDecisionMail,
  sendProposalStatusMail,
  sendReportStatusMail,
}