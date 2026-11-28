import UIKit

// 传统入口：避免 swiftc 多文件编译时对 @main 的处理差异
UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv,
                  nil, NSStringFromClass(AppDelegate.self))
