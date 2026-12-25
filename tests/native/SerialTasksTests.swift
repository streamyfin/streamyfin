import Foundation

private actor Screen {
    private(set) var shown: [Int] = []
    func show(_ state: Int) { shown.append(state) }
}

@main
enum SerialTasksTests {
    static func main() async {
        let screen = Screen()
        let tasks = SerialTasks()
        // Each one is faster than the one before it.
        for state in 1...5 {
            tasks.add {
                try? await Task.sleep(nanoseconds: UInt64(6 - state) * 10_000_000)
                await screen.show(state)
            }
        }
        await tasks.add {}.value
        let shown = await screen.shown
        precondition(shown == [1, 2, 3, 4, 5], "\(shown)")
        print("SerialTasks: all checks passed")
    }
}
