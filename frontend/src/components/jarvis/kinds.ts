// What a block of the day is for, in words and in colour. Colour is never the only signal:
// every block also carries its label.

export const KIND_LABEL: Record<string, string> = {
  meeting: "Meeting",
  deep: "Focus",
  admin: "Admin",
  comms: "Comms",
  replies: "Replies",
};

export const KIND_BAR: Record<string, string> = {
  meeting: "bg-kind-meeting",
  deep: "bg-kind-deep",
  admin: "bg-kind-admin",
  comms: "bg-kind-admin",
  replies: "bg-kind-replies",
};

export const KIND_TEXT: Record<string, string> = {
  meeting: "text-kind-meeting",
  deep: "text-kind-deep",
  admin: "text-kind-admin",
  comms: "text-kind-admin",
  replies: "text-kind-replies",
};
