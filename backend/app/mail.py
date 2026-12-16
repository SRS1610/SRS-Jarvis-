"""Email through the owner's own mail server (SMTP_URL): sign-in links, the welcome, a test, the weekly summary.

Only ever to the owner's address. A message carries what it says and nothing else: no tokens other
than a sign-in link the owner asked for, and no message content from the inbox.
"""

from __future__ import annotations

import logging
import smtplib
import urllib.parse
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

from .config import get_settings

log = logging.getLogger("jarvis.mail")


class MailError(Exception):
    """The mail server could not be reached or refused the message. The text is safe to show the owner."""


def configured() -> bool:
    return bool(get_settings().smtp_url)


def server_label() -> str:
    """Where mail goes, for the owner to recognise, without the user name or password."""
    u = urllib.parse.urlsplit(get_settings().smtp_url or "")
    if not u.hostname:
        return ""
    return f"{u.hostname}:{u.port or (465 if u.scheme == 'smtps' else 587)}"


def send(to: str, subject: str, body: str) -> None:
    """Send one plain-text message. Raises MailError with a reason the owner can act on."""
    s = get_settings()
    u = urllib.parse.urlsplit(s.smtp_url or "")
    if u.scheme not in ("smtp", "smtps") or not u.hostname:
        raise MailError("No mail server is set. Set SMTP_URL, for example smtp://user:password@smtp.example.com:587.")
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = s.mail_from, to, subject
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=(s.mail_from.rsplit("@", 1)[-1] if "@" in s.mail_from else None))
    msg.set_content(body)
    port = u.port or (465 if u.scheme == "smtps" else 587)
    deliver(msg, u.hostname, port, ssl=u.scheme == "smtps", user=urllib.parse.unquote(u.username or ""),
            password=urllib.parse.unquote(u.password or ""), sender_hint="Check MAIL_FROM.")


def deliver(msg: EmailMessage, host: str, port: int, *, ssl: bool, user: str = "", password: str = "",
            sender_hint: str = "") -> None:
    """Hand one message to an SMTP server: TLS from the start (ssl, usually port 465) or STARTTLS (any port but 25).
    Raises MailError with a reason the owner can act on; the password never appears in it."""
    to = ", ".join(a for a in (msg.get("To"), msg.get("Cc")) if a)
    try:
        cls = smtplib.SMTP_SSL if ssl else smtplib.SMTP
        with cls(host, port, timeout=15) as smtp:
            if not ssl and port != 25:
                smtp.starttls()
            if user:
                smtp.login(user, password)
            smtp.send_message(msg)
    except smtplib.SMTPAuthenticationError as e:
        raise MailError(f"The mail server {host} refused the user name or password.") from e
    except smtplib.SMTPRecipientsRefused as e:
        raise MailError(f"The mail server {host} refused to deliver to {to}.") from e
    except smtplib.SMTPSenderRefused as e:
        raise MailError(f"The mail server {host} refused the sender {msg.get('From')}. {sender_hint}".strip()) from e
    except smtplib.SMTPNotSupportedError as e:
        raise MailError(f"The mail server {host} does not offer encryption on port {port}. "
                        "Use port 465 with TLS, or port 587.") from e
    except (smtplib.SMTPException, OSError) as e:
        raise MailError(f"Could not reach the mail server {host} on port {port}.") from e


def welcome(name: str, email: str) -> tuple[str, str]:
    """The welcome sent once when the owner account is new. No sign-in link: one that expires in minutes
    is no use in a welcome, and the mailbox keeps no credential."""
    s = get_settings()
    return ("Welcome to Argus", f"""Hello {name},

Argus is set up for {email} and ready at {s.frontend_url}

To sign in, open that address and enter this email address. Argus sends you a sign-in link that
works once and expires in {s.magic_link_minutes} minutes. Nobody else can sign in.

Your first steps:
- Connect Google (Gmail and Calendar) on the Connections page. It starts read-only.
- Choose your town in Settings, under Weather.
- Ask "What is my update for the day?"

Argus never sends a message, answers an invitation or changes your calendar until you confirm it.

If you did not set up Argus, ignore this email and tell whoever runs this server.
""")  # noqa: S608 - an email; the words "update ... set" are not SQL


def test_message(name: str) -> tuple[str, str]:
    s = get_settings()
    return ("Argus test email", f"""Hello {name},

This is the test email you asked for in Settings. Your mail server works: Argus can send you
sign-in links.

Sent from {s.mail_from} through {server_label()}.
""")


def sign_in_link(link: str, code: str = "") -> tuple[str, str]:
    s = get_settings()
    body = f"Open this link to sign in to Argus. It works once and expires in {s.magic_link_minutes} minutes.\n\n{link}\n\n"
    if code:
        body += (f"In the Argus app on your phone's home screen, type this code instead: {code}\n"
                 "It works once, in the same time.\n\n")
    return ("Your Argus sign-in link", body + "If you did not ask for it, ignore this email.")


def confirm_address(link: str) -> tuple[str, str]:
    return ("Confirm your Argus email address",
            f"Confirm this email address to finish setting up your Argus account.\n\n{link}\n\n"
            "The link works once and expires in 60 minutes.\n\nIf you did not create an account, ignore this email.")


def finish_setup(link: str) -> tuple[str, str]:
    """For an address that already has an account, confirmed or not: one link that sets a password and confirms it."""
    return ("Finish signing in to Argus",
            "This email address already has an Argus account. Open this link to choose a password and sign in. "
            f"It works once and expires in 60 minutes, and it also confirms the address.\n\n{link}\n\n"
            "If you did not ask for this, ignore this email. Nothing changes.")


def reset_password(link: str) -> tuple[str, str]:
    return ("Choose a new Argus password",
            f"Open this link to choose a new password for Argus. It works once and expires in 60 minutes.\n\n{link}\n\n"
            "If you did not ask for this, ignore this email. Your password stays as it is.")
