export const CANOPY_WIKI_URL = "/wiki/1"

export function getHelpfulResourceLinks() {
  return [
    {
      label: "Canopy Wiki",
      description: "Training, process guides, and team reference material.",
      href: CANOPY_WIKI_URL,
      external: false,
      image: "/training-wiki.jpg",
    },
    {
      label: "Department Directory",
      description: "Find the right group when you need help.",
      href: "/department-directory",
      external: false,
      image: "/department-directory.png",
    },
    {
      label: "Compliment Your Team",
      description: "Send recognition when someone makes the work easier.",
      href: "https://docs.google.com/forms/d/e/1FAIpQLSd8FR2h37lG3e64t9_qNIoAn6qkUQaiycSyTzrGQO4unHaceA/viewform",
      external: true,
      image: "/compliment-employee.jpg",
    },
  ]
}
